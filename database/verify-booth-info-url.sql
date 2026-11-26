-- Verify Stage 8C booth info URL constraints, RPCs, imports, reconciliation, map replacement and auth.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.info_url_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

create function pg_temp.info_url_item(p_task uuid,p_name text) returns jsonb
language sql immutable as $$
  select jsonb_build_object('taskId',p_task,'name',p_name,'referenceUnitPriceMinor',500,'quantity',1,
    'maxUnitPriceMinor',600,'images','[]'::jsonb);
$$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_runner uuid:=gen_random_uuid();
  v_other_day uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_hall_pad uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_template_pad uuid:=gen_random_uuid();
  v_day1 date:=date '2099-11-27';
  v_day2 date:=date '2099-11-28';
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_location_pad jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall_pad,'hallName','West');
  v_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Booth info URL fixture",
    "numbering":{"format":"hyphenated","numberWidth":2},"cells":[
      {"id":"c1","prefix":"A","number":1,"split":"single","geometry":{"x":0.05,"y":0.1,"width":0.15,"height":0.15}},
      {"id":"c2","prefix":"A","number":2,"split":"single","geometry":{"x":0.25,"y":0.1,"width":0.15,"height":0.15}},
      {"id":"c3","prefix":"A","number":3,"split":"single","geometry":{"x":0.45,"y":0.1,"width":0.15,"height":0.15}},
      {"id":"c4","prefix":"A","number":4,"split":"double","splitDirection":"vertical","geometry":{"x":0.65,"y":0.1,"width":0.15,"height":0.15}},
      {"id":"c5","prefix":"A","number":5,"split":"double","splitDirection":"vertical","geometry":{"x":0.05,"y":0.4,"width":0.15,"height":0.15}},
      {"id":"c6","prefix":"A","number":6,"split":"single","geometry":{"x":0.25,"y":0.4,"width":0.15,"height":0.15}}
    ]}';
  v_file_pad constant jsonb:='{"format":"stallrun.map-template.v1","name":"Booth info URL padding fixture",
    "numbering":{"format":"hyphenated","numberWidth":1},"cells":[
      {"id":"p1","prefix":"A","number":1,"split":"single","geometry":{"x":0.05,"y":0.1,"width":0.15,"height":0.15}},
      {"id":"p2","prefix":"A","number":2,"split":"single","geometry":{"x":0.25,"y":0.1,"width":0.15,"height":0.15}}
    ]}';
  v_map1 uuid;
  v_map2 uuid;
  v_map_pad uuid;
  v_map1_version uuid;
  v_map_pad_version uuid;
  v_booth1 uuid;
  v_booth2 uuid;
  v_booth3 uuid;
  v_booth_day2 uuid;
  v_booth_pad1 uuid;
  v_a4 uuid;
  v_b4 uuid;
  v_a5 uuid;
  v_b5 uuid;
  v_joined4 uuid;
  v_joined5 uuid;
  v_task1 uuid:=gen_random_uuid();
  v_task1_b uuid:=gen_random_uuid();
  v_task2 uuid:=gen_random_uuid();
  v_task4 uuid:=gen_random_uuid();
  v_task_day2 uuid:=gen_random_uuid();
  v_task_pad uuid:=gen_random_uuid();
  v_imported_task uuid;
  v_imported_joined_task uuid;
  v_op uuid:=gen_random_uuid();
  v_note_op uuid:=gen_random_uuid();
  v_note_path text;
  v_bad text;
  v_bad_urls text[];
  v_max_url text:='https://example.com/'||repeat('a',2028);
  v_overlong_url text:='https://example.com/'||repeat('a',2029);
  v_catalog jsonb;
  v_booth_row jsonb;
  v_task_row jsonb;
  v_rev text;
  v_receipt jsonb;
  v_doc jsonb;
  v_preview jsonb;
  v_report jsonb;
  v_line jsonb;
  v_req_key text;
  v_purchase jsonb;
  v_alloc jsonb;
  v_expense_receipt uuid;
begin
  -- Privilege boundaries.
  if has_function_privilege('anon','public.task_entry_add(uuid,uuid,uuid,jsonb)','EXECUTE')
    or has_function_privilege('anon','public.task_booth_edit(uuid,uuid,uuid,jsonb)','EXECUTE')
    or has_function_privilege('anon','public.task_booth_edit_with_order_images(uuid,uuid,uuid,jsonb)','EXECUTE')
    or has_table_privilege('authenticated','public.event_booths','UPDATE')
    or has_table_privilege('anon','public.event_booths','SELECT')
    or has_table_privilege('authenticated','private.task_joined_booths','SELECT')
    or has_function_privilege('authenticated','private.booth_info_url_value(jsonb)','EXECUTE')
    or has_function_privilege('authenticated','private.effective_booth_info_url(text,boolean,text)','EXECUTE') then
    raise exception 'Booth info URL exposed unexpected table or function privileges.';
  end if;

  -- Direct helper validation and HTTPS-only demand_link preservation.
  if char_length(v_max_url)<>2048 or char_length(v_overlong_url)<>2049 then
    raise exception 'Fixture URL length setup mismatch.';
  end if;
  if private.booth_info_url_value(to_jsonb('  https://x.com/@circle_name?a=1#top  '::text)) is distinct from 'https://x.com/@circle_name?a=1#top'
    or private.booth_info_url_value(to_jsonb('　http://example.jp:8080/menu　'::text)) is distinct from 'http://example.jp:8080/menu'
    or private.booth_info_url_value(to_jsonb('https://[::1]:8080/menu'::text)) is distinct from 'https://[::1]:8080/menu'
    or private.booth_info_url_value(to_jsonb(v_max_url)) is distinct from v_max_url
    or private.effective_booth_info_url(null,false,'https://imported.example') is distinct from 'https://imported.example'
    or private.effective_booth_info_url('https://override.example',false,'https://imported.example') is distinct from 'https://override.example'
    or private.effective_booth_info_url(null,true,'https://imported.example') is not null then
    raise exception 'Helper functions did not normalize or resolve booth info URLs as specified.';
  end if;
  begin
    perform private.demand_link(to_jsonb('http://example.com/image.png'::text));
    raise exception 'private.demand_link was weakened to accept plain http://.';
  exception when invalid_parameter_value then null; end;

  v_bad_urls:=array[
    '',
    '   ',
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'ftp://example.com/file',
    'https://',
    'https:///only-path',
    'https://user:pass@x.com',
    'https://user@x.com/path',
    'https://@x.com',
    'https://example.com:bad',
    'https://example.com:99999',
    'https://example.com:',
    'https://:80/path',
    'https://[bad]/path',
    'https://foo%20bar.com/path',
    'https://x.com/a b',
    'https://x.com/a　b',
    'https://x.com\'||'evil',
    'https://x.com/'||chr(10),
    'https://x.com/'||chr(13),
    'https://x.com/'||chr(9),
    'https://x.com/'||chr(7),
    v_overlong_url
  ];
  foreach v_bad in array v_bad_urls loop
    begin
      perform private.booth_info_url_value(to_jsonb(v_bad));
      raise exception 'booth_info_url_value accepted invalid URL: %',v_bad;
    exception when invalid_parameter_value then null; end;
  end loop;
  begin
    perform private.booth_info_url_value('123'::jsonb);
    raise exception 'booth_info_url_value accepted non-string JSON.';
  exception when invalid_parameter_value then null; end;

  -- Fixture team, users, event, maps, booths.
  insert into auth.users(id) values(v_owner),(v_runner),(v_other_day);
  insert into public.teams(id,name,created_by) values(v_team,'Booth info URL verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),
    (v_team,v_runner,'member','Runner','event_guest'),
    (v_team,v_other_day,'member','Day 2 guest','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Booth info URL fixture');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East'),(v_hall_pad,v_team,v_venue,'West');

  set local role authenticated;
  perform pg_temp.info_url_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day1,v_day2],0);
  perform public.save_map_draft(v_team,null,v_template,0,v_file,v_location,null,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_template,1,
    jsonb_set(jsonb_set(v_file,'{cells,0,geometry,y}','0.2'::jsonb),'{cells,3,id}','"c4-moved"'::jsonb),v_location,null,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_template_pad,0,v_file_pad,v_location_pad,null,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_template_pad,1,
    jsonb_set(v_file_pad,'{numbering,numberWidth}','2'::jsonb),v_location_pad,null,gen_random_uuid());
  v_map1:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day1)->>'published_map_id')::uuid;
  v_map2:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day2)->>'published_map_id')::uuid;
  v_map_pad:=(public.apply_activity_map_for_day(v_team,v_event,v_hall_pad,v_template_pad,1,0,gen_random_uuid(),v_day1)->>'published_map_id')::uuid;
  select template_version_id into strict v_map1_version from public.event_maps where id=v_map1;
  select template_version_id into strict v_map_pad_version from public.event_maps where id=v_map_pad;
  select id into strict v_booth1 from public.event_booths where event_map_id=v_map1 and normalized_booth_code='A-01';
  select id into strict v_booth2 from public.event_booths where event_map_id=v_map1 and normalized_booth_code='A-02';
  select id into strict v_booth3 from public.event_booths where event_map_id=v_map1 and normalized_booth_code='A-03';
  select id into strict v_booth_day2 from public.event_booths where event_map_id=v_map2 and normalized_booth_code='A-01';
  select id into strict v_booth_pad1 from public.event_booths where event_map_id=v_map_pad and normalized_booth_code='A-1';
  select id into strict v_a4 from public.event_booths where event_map_id=v_map1 and normalized_booth_code='A-04a';
  select id into strict v_b4 from public.event_booths where event_map_id=v_map1 and normalized_booth_code='A-04b';
  select id into strict v_a5 from public.event_booths where event_map_id=v_map1 and normalized_booth_code='A-05a';
  select id into strict v_b5 from public.event_booths where event_map_id=v_map1 and normalized_booth_code='A-05b';
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_runner,v_day1),(v_team,v_event,v_other_day,v_day2);

  -- Table-level CHECK constraints & immutability guard on public.event_booths.
  foreach v_bad in array v_bad_urls loop
    begin
      update public.event_booths set info_url=v_bad where id=v_booth1;
      raise exception 'event_booths CHECK accepted invalid URL: %',v_bad;
    exception when check_violation then null; end;
  end loop;
  begin
    update public.event_booths set info_url='https://valid.example',info_url_cleared=true where id=v_booth1;
    raise exception 'event_booths CHECK accepted non-null info_url with info_url_cleared=true.';
  exception when check_violation then null; end;
  begin
    update public.event_booths set geometry=geometry where id=v_booth1;
    raise exception 'event_booths immutability trigger allowed a no-op geometry update.';
  exception when sqlstate '55000' then null; end;
  begin
    update public.event_booths set normalized_booth_code='Z-99' where id=v_booth1;
    raise exception 'event_booths immutability trigger allowed changing booth code.';
  exception when sqlstate '55000' then null; end;

  -- Table-level CHECK constraints on private.task_joined_booths.
  insert into private.task_joined_booths(team_id,event_id,event_map_id,booth_a_id,booth_b_id)
    values(v_team,v_event,v_map1,v_a4,v_b4) returning id into v_joined4;
  foreach v_bad in array v_bad_urls loop
    begin
      update private.task_joined_booths set info_url=v_bad where id=v_joined4;
      raise exception 'task_joined_booths CHECK accepted invalid URL: %',v_bad;
    exception when check_violation then null; end;
  end loop;
  begin
    update private.task_joined_booths set info_url='https://valid.example',info_url_cleared=true where id=v_joined4;
    raise exception 'task_joined_booths CHECK accepted non-null info_url with info_url_cleared=true.';
  exception when check_violation then null; end;

  -- Non-manager authorization checks (42501).
  set local role authenticated;
  perform pg_temp.info_url_actor(v_runner);
  begin
    perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'boothId',v_booth1,'boothInfoUrl','https://example.com/a1','customerName','Runner attempt','priority','normal',
      'items',jsonb_build_array(pg_temp.info_url_item(gen_random_uuid(),'Item'))));
    raise exception 'Non-manager executed task_entry_add.';
  exception when insufficient_privilege then null; end;

  -- 1. task_entry_add + task_entry_catalog (single & joined) + omit preserves + blank clears.
  perform pg_temp.info_url_actor(v_owner);
  begin
    perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'boothId',v_booth1,'boothInfoUrl','javascript:alert(1)','customerName','Alice','priority','normal',
      'items',jsonb_build_array(pg_temp.info_url_item(gen_random_uuid(),'Bad URL item'))));
    raise exception 'task_entry_add accepted javascript: URL.';
  exception when invalid_parameter_value then null; end;

  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'boothId',v_booth1,'boothInfoUrl','  https://example.com/@circle-a1  ','customerName','Alice','priority','normal',
    'items',jsonb_build_array(pg_temp.info_url_item(v_task1,'Book A1'))));
  -- Omitting boothInfoUrl preserves existing URL.
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'boothId',v_booth1,'customerName','Bob','priority','normal',
    'items',jsonb_build_array(pg_temp.info_url_item(v_task1_b,'Book A1'))));
  -- Joined booth info URL isolated from physical halves.
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'boothId',v_a4,'joinedBoothId',v_b4,'boothInfoUrl','http://example.org/joined-a4','customerName','Alice','priority','normal',
    'items',jsonb_build_array(pg_temp.info_url_item(v_task4,'Joined Book'))));
  -- Day 2 booth URL for cross-day isolation check.
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'boothId',v_booth_day2,'boothInfoUrl','https://secret-day2.example/circle','customerName','Day2 Buyer','priority','normal',
    'items',jsonb_build_array(pg_temp.info_url_item(v_task_day2,'Day2 Book'))));
  -- Blank string on task_entry_add clears URL.
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'boothId',v_booth2,'boothInfoUrl','https://temp.example/a2','customerName','Alice','priority','normal',
    'items',jsonb_build_array(pg_temp.info_url_item(v_task2,'Temp Book'))));
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'boothId',v_booth2,'boothInfoUrl','','customerName','Alice','priority','normal',
    'items',jsonb_build_array(pg_temp.info_url_item(gen_random_uuid(),'Cleared Book'))));

  v_catalog:=public.task_entry_catalog(v_team,v_event);
  select b into strict v_booth_row from jsonb_array_elements(v_catalog->'halls') h,
    jsonb_array_elements(h->'booths') b where b->>'id'=v_booth1::text;
  if v_booth_row->>'boothInfoUrl' is distinct from 'https://example.com/@circle-a1'
    or v_booth_row->>'boothURL' is distinct from 'https://example.com/@circle-a1' then
    raise exception 'task_entry_catalog single booth URL mismatch: %',v_booth_row;
  end if;
  select b into strict v_booth_row from jsonb_array_elements(v_catalog->'halls') h,
    jsonb_array_elements(h->'booths') b where b->>'id'=v_booth2::text;
  if v_booth_row->>'boothInfoUrl' is not null or v_booth_row->>'boothURL' is not null then
    raise exception 'Blank boothInfoUrl in task_entry_add did not clear catalog URL: %',v_booth_row;
  end if;
  select b into strict v_booth_row from jsonb_array_elements(v_catalog->'halls') h,
    jsonb_array_elements(h->'booths') b where b->>'id'=v_a4::text;
  if v_booth_row->>'boothInfoUrl' is not null or v_booth_row->>'boothURL' is not null
    or v_booth_row#>>'{joinedBooth,boothInfoUrl}' is distinct from 'http://example.org/joined-a4'
    or v_booth_row#>>'{joinedBooth,boothURL}' is distinct from 'http://example.org/joined-a4' then
    raise exception 'Joined booth URL leaked to half or missing on joinedBooth: %',v_booth_row;
  end if;

  -- Cross-day isolation for runner (Day 1 only).
  perform pg_temp.info_url_actor(v_runner);
  if public.task_entry_catalog(v_team,v_event)::text like '%secret-day2.example%'
    or exists(select 1 from public.list_demand_tasks(v_team,v_event) t where t->>'boothInfoUrl' like '%secret-day2.example%')
    or public.field_reconciliation_report(v_team,v_event)::text like '%secret-day2.example%' then
    raise exception 'Day 1 participant saw Day 2 boothInfoUrl.';
  end if;
  begin
    perform public.task_booth_edit(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'boothId',v_booth1,'expectedEventRevision',public.field_snapshot(v_team,v_event)->>'revision',
      'boothInfoUrl','https://runner-forbidden.example','items','[]'::jsonb));
    raise exception 'Non-manager executed task_booth_edit.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.task_booth_edit_with_order_images(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'boothId',v_booth1,'expectedEventRevision',public.field_snapshot(v_team,v_event)->>'revision',
      'boothInfoUrl','https://runner-forbidden.example','items','[]'::jsonb));
    raise exception 'Non-manager executed task_booth_edit_with_order_images.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'type','edit','items',jsonb_build_array(jsonb_build_object('taskId',v_task1,'version','1')),
      'boothInfoUrl','https://runner-forbidden.example'));
    raise exception 'Non-manager executed field_task_location_command edit with boothInfoUrl.';
  exception when insufficient_privilege then null; end;

  -- 2. Demand import with boothUrl, infoUrl (including http://), conflicting aliases, HTTPS-only image check.
  perform pg_temp.info_url_actor(v_owner);
  v_doc:=jsonb_build_object(
    'format','stallrun.demand-import.v2','sourceSystem','verify-info-url','currency','JPY',
    'customers',jsonb_build_array(jsonb_build_object('customerRef','c1','displayName','Importer')),
    'booths',jsonb_build_array(
      jsonb_build_object('boothRef','b3','day',1,'venueName','Tokyo','hallName','East','boothCode','A-03',
        'boothUrl','http://imported-single.example/page'),
      jsonb_build_object('boothRef','b5','day',1,'venueName','Tokyo','hallName','East','boothCode','A-05ab',
        'infoUrl','http://imported-joined.example/menu','boothURL','http://imported-joined.example/menu')
    ),
    'requests',jsonb_build_array(
      jsonb_build_object('externalRequestId','imp-3','customerRef','c1','boothRef','b3','itemName','Imported Single',
        'quantityRequested',1,'unitLabel','冊','maxUnitPriceMinor',700),
      jsonb_build_object('externalRequestId','imp-5','customerRef','c1','boothRef','b5','itemName','Imported Joined',
        'quantityRequested',1,'unitLabel','冊','maxUnitPriceMinor',800)
    ));
  -- Reject conflicting aliases.
  begin
    perform public.preview_demand_import(v_team,v_event,
      jsonb_set(v_doc,'{booths,0,infoUrl}','"https://conflict.example"'));
    raise exception 'Demand import accepted conflicting boothUrl and infoUrl.';
  exception when invalid_parameter_value then null; end;
  -- Reject invalid URL in infoUrl.
  begin
    perform public.preview_demand_import(v_team,v_event,
      jsonb_set(v_doc,'{booths,0,boothUrl}','"https://user:pass@x.com"'));
    raise exception 'Demand import accepted credentials in boothUrl.';
  exception when invalid_parameter_value then null; end;
  -- Ensure demand_images still requires HTTPS.
  begin
    perform public.preview_demand_import(v_team,v_event,
      jsonb_set(v_doc,'{booths,0,boothImage}','[{"url":"http://insecure.example/img.png"}]'::jsonb));
    raise exception 'Demand import weakened boothImage to accept http://.';
  exception when invalid_parameter_value then null; end;

  v_preview:=public.preview_demand_import(v_team,v_event,v_doc);
  if v_preview->>'canCommit' is distinct from 'true' then
    raise exception 'Valid boothUrl/infoUrl import could not commit: %',v_preview;
  end if;
  perform public.commit_demand_import(v_team,v_event,(v_preview->>'batchId')::uuid);
  select (t->>'taskId')::uuid into strict v_imported_task from public.list_demand_tasks(v_team,v_event) t
    where t->>'itemName'='Imported Single';
  select (t->>'taskId')::uuid,(t->>'eventBoothId')::uuid into strict v_imported_joined_task,v_joined5
    from public.list_demand_tasks(v_team,v_event) t where t->>'itemName'='Imported Joined';
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_imported_task::text;
  if v_task_row->>'boothInfoUrl' is distinct from 'http://imported-single.example/page'
    or v_task_row->>'boothURL' is distinct from 'http://imported-single.example/page' then
    raise exception 'Imported single boothUrl not projected: %',v_task_row;
  end if;
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_imported_joined_task::text;
  if v_task_row->>'boothInfoUrl' is distinct from 'http://imported-joined.example/menu'
    or v_task_row->>'boothURL' is distinct from 'http://imported-joined.example/menu' then
    raise exception 'Imported joined infoUrl not projected: %',v_task_row;
  end if;
  reset role;
  if not exists(select 1 from public.event_booths where id=v_booth3 and info_url='http://imported-single.example/page' and not info_url_cleared)
    or not exists(select 1 from private.task_joined_booths where id=v_joined5 and info_url='http://imported-joined.example/menu' and not info_url_cleared) then
    raise exception 'commit_demand_import did not populate event_booths/task_joined_booths info_url.';
  end if;

  -- 3. task_booth_edit: edit ONLY boothInfoUrl (items: []), clear imported URL (single & joined) and keep it cleared.
  set local role authenticated;
  perform pg_temp.info_url_actor(v_owner);
  v_rev:=public.field_snapshot(v_team,v_event)->>'revision';
  begin
    perform public.task_booth_edit(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'boothId',v_booth3,'expectedEventRevision',v_rev,'boothInfoUrl','javascript:alert(1)','items','[]'::jsonb));
    raise exception 'task_booth_edit accepted javascript: URL.';
  exception when invalid_parameter_value then null; end;
  v_receipt:=public.task_booth_edit(v_team,v_event,v_op,jsonb_build_object(
    'boothId',v_booth3,'expectedEventRevision',v_rev,'boothInfoUrl',null,'items','[]'::jsonb));
  if (v_receipt->>'revision')::bigint <= v_rev::bigint
    or public.task_booth_edit(v_team,v_event,v_op,jsonb_build_object(
      'boothId',v_booth3,'expectedEventRevision',v_rev,'boothInfoUrl',null,'items','[]'::jsonb)) is distinct from v_receipt then
    raise exception 'Clearing imported boothInfoUrl did not advance revision or replay cleanly: %',v_receipt;
  end if;
  -- Also test joined booth set/change/clear via task_booth_edit (empty string clears imported URL).
  v_rev:=v_receipt->>'revision';
  v_receipt:=public.task_booth_edit(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'boothId',v_joined5,'expectedEventRevision',v_rev,'boothInfoUrl','https://changed-joined.example/a5','items','[]'::jsonb));
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_imported_joined_task::text;
  if v_task_row->>'boothInfoUrl' is distinct from 'https://changed-joined.example/a5' then
    raise exception 'task_booth_edit did not update joined boothInfoUrl: %',v_task_row;
  end if;
  v_receipt:=public.task_booth_edit(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'boothId',v_joined5,'expectedEventRevision',v_receipt->>'revision','boothInfoUrl','','items','[]'::jsonb));
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_imported_joined_task::text;
  if v_task_row->>'boothInfoUrl' is not null or v_task_row->>'boothURL' is not null then
    raise exception 'Clearing joined imported boothInfoUrl with blank string did not clear it: %',v_task_row;
  end if;
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_imported_task::text;
  if v_task_row->>'boothInfoUrl' is not null or v_task_row->>'boothURL' is not null then
    raise exception 'Cleared imported URL still appeared in list_demand_tasks: %',v_task_row;
  end if;
  -- Another import on the same booth with the same imported URL must not resurrect the cleared URL.
  v_preview:=public.preview_demand_import(v_team,v_event,jsonb_build_object(
    'format','stallrun.demand-import.v2','sourceSystem','verify-info-url','currency','JPY',
    'customers',jsonb_build_array(jsonb_build_object('customerRef','c1','displayName','Importer')),
    'booths',jsonb_build_array(jsonb_build_object('boothRef','b3','day',1,'venueName','Tokyo','hallName','East','boothCode','A-03',
      'boothUrl','http://imported-single.example/page')),
    'requests',jsonb_build_array(jsonb_build_object('externalRequestId','imp-3b','customerRef','c1','boothRef','b3','itemName','Imported Second',
      'quantityRequested',1,'unitLabel','冊','maxUnitPriceMinor',700))));
  perform public.commit_demand_import(v_team,v_event,(v_preview->>'batchId')::uuid);
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_imported_task::text;
  if v_task_row->>'boothInfoUrl' is not null or v_task_row->>'boothURL' is not null then
    raise exception 'Cleared imported URL was resurrected by a subsequent import: %',v_task_row;
  end if;
  reset role;
  if not exists(select 1 from private.demand_booth_details where event_booth_id=v_booth3 and booth_url='http://imported-single.example/page')
    or not exists(select 1 from public.event_booths where id=v_booth3 and info_url is null and info_url_cleared) then
    raise exception 'Clearing URL mutated original demand_booth_details or lost info_url_cleared flag.';
  end if;

  -- 4. task_booth_edit_with_order_images: boothInfoUrl-only (items: []) and combined with noteImages.
  set local role authenticated;
  perform pg_temp.info_url_actor(v_owner);
  v_rev:=public.field_snapshot(v_team,v_event)->>'revision';
  v_receipt:=public.task_booth_edit_with_order_images(v_team,v_event,v_note_op,jsonb_build_object(
    'boothId',v_booth1,'expectedEventRevision',v_rev,'boothInfoUrl','https://updated-via-wrapper.example/a1','items','[]'::jsonb));
  if (v_receipt->>'revision')::bigint <= v_rev::bigint
    or public.task_booth_edit_with_order_images(v_team,v_event,v_note_op,jsonb_build_object(
      'boothId',v_booth1,'expectedEventRevision',v_rev,'boothInfoUrl','https://updated-via-wrapper.example/a1','items','[]'::jsonb)) is distinct from v_receipt then
    raise exception 'task_booth_edit_with_order_images failed on empty items + boothInfoUrl: %',v_receipt;
  end if;
  v_note_path:=concat_ws('/',v_team,v_event,v_task1,v_owner||'-'||gen_random_uuid()||'.png');
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-demand-images',v_note_path,v_owner::text);
  v_rev:=public.field_snapshot(v_team,v_event)->>'revision';
  perform public.task_booth_edit_with_order_images(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'boothId',v_booth1,'expectedEventRevision',v_rev,'boothInfoUrl','https://combined-wrapper.example/a1',
    'items',jsonb_build_array(jsonb_build_object('taskId',v_task1,'version','1','noteImages',jsonb_build_array(v_note_path)))));
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_task1::text;
  if v_task_row->>'boothInfoUrl' is distinct from 'https://combined-wrapper.example/a1'
    or v_task_row#>>'{orderNoteImages,0,path}' is distinct from v_note_path then
    raise exception 'Combined task_booth_edit_with_order_images lost boothInfoUrl or noteImages: %',v_task_row;
  end if;

  -- 5. field_task_location_command (type='edit') with optional boothInfoUrl on single & joined booths,
  -- plus relocation projecting destination booth URL (or null if unmapped).
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','edit','items',jsonb_build_array(jsonb_build_object('taskId',v_task4,'version','1')),
    'boothInfoUrl','https://edited-joined.example/a4'));
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_task4::text;
  if v_task_row->>'boothInfoUrl' is distinct from 'https://edited-joined.example/a4'
    or v_task_row->>'boothURL' is distinct from 'https://edited-joined.example/a4' then
    raise exception 'field_task_location_command edit did not update joined boothInfoUrl: %',v_task_row;
  end if;
  -- Omitting boothInfoUrl on edit leaves booth URL untouched; relocating to unmapped yields null.
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','edit','items',jsonb_build_array(jsonb_build_object('taskId',v_task2,'version','1')),
    'boothInfoUrl','https://single-via-edit.example/a2'));
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','edit','items',jsonb_build_array(jsonb_build_object('taskId',v_task2,'version','2')),
    'product',jsonb_build_object('itemName','Temp Book Renamed')));
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_task2::text;
  if v_task_row->>'boothInfoUrl' is distinct from 'https://single-via-edit.example/a2' then
    raise exception 'field_task_location_command edit without boothInfoUrl altered URL: %',v_task_row;
  end if;
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','relocate','items',jsonb_build_array(jsonb_build_object('taskId',v_task2,'version','3')),
    'boothCode','Z-99'));
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_task2::text;
  if v_task_row->>'boothInfoUrl' is not null or v_task_row->>'boothURL' is not null then
    raise exception 'Unmapped relocated task leaked source boothInfoUrl: %',v_task_row;
  end if;
  begin
    perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'type','relocate','items',jsonb_build_array(jsonb_build_object('taskId',v_task4,'version','2')),
      'boothCode','A-04ab','boothInfoUrl','https://bad-type.example'));
    raise exception 'field_task_location_command accepted boothInfoUrl on relocate.';
  exception when invalid_parameter_value then null; end;

  -- 6. field_reconciliation_report: merchandise, booth expense, and unallocated lines all carry boothInfoUrl.
  v_req_key:=jsonb_build_array('Book A1',500,'件')::text;
  v_purchase:=public.record_field_booth_purchase(v_team,v_event,v_owner,gen_random_uuid(),v_task1,jsonb_build_object(
    'outcome','purchased','note','excess receipt','amountSource','manual','amountMinor',1500,'imagePaths','[]'::jsonb,
    'products',jsonb_build_array(jsonb_build_object('key',v_req_key,'quantity',3,'amountMinor',1500,'actualUnitPriceMinor',500)),
    'lines',jsonb_build_array(
      jsonb_build_object('taskId',v_task1,'version','2','key',v_req_key),
      jsonb_build_object('taskId',v_task1_b,'version','1','key',v_req_key))));
  v_alloc:=public.list_field_booth_purchase_allocations(v_team,v_event,v_owner,v_day1,false)->0;
  perform public.allocate_field_booth_purchase(v_team,v_event,v_owner,gen_random_uuid(),
    (v_alloc->>'id')::uuid,v_alloc->>'revision',
    jsonb_build_object(v_task1,1,v_task1_b,1),jsonb_build_object(v_req_key,1));
  -- Record a booth expense on joined booth A-04ab.
  v_req_key:=jsonb_build_array('Joined Book',500,'件')::text;
  perform public.record_field_booth_purchase(v_team,v_event,v_owner,gen_random_uuid(),v_task4,jsonb_build_object(
    'outcome','unavailable','note','queue ticket fee','amountSource','manual','amountMinor',300,'imagePaths','[]'::jsonb,
    'products',jsonb_build_array(jsonb_build_object('key',v_req_key,'quantity',0,'amountMinor',0,'actualUnitPriceMinor',0)),
    'lines',jsonb_build_array(jsonb_build_object('taskId',v_task4,'version','2','key',v_req_key))));

  v_report:=public.field_reconciliation_report(v_team,v_event,v_day1);
  select l into strict v_line from jsonb_array_elements(v_report->'lines') l where l->>'taskId'=v_task1::text;
  if v_line->>'boothInfoUrl' is distinct from 'https://combined-wrapper.example/a1' then
    raise exception 'Merchandise line missing boothInfoUrl: %',v_line;
  end if;
  select l into strict v_line from jsonb_array_elements(v_report->'lines') l where l->>'taskId'=v_task4::text;
  if v_line->>'boothInfoUrl' is distinct from 'https://edited-joined.example/a4' then
    raise exception 'Joined merchandise line missing boothInfoUrl: %',v_line;
  end if;
  select l into strict v_line from jsonb_array_elements(v_report->'lines') l where l->>'taskId'=v_imported_task::text;
  if not (v_line ? 'boothInfoUrl') or v_line->>'boothInfoUrl' is not null then
    raise exception 'Cleared merchandise line did not project null boothInfoUrl: %',v_line;
  end if;
  select l into strict v_line from jsonb_array_elements(v_report->'lines') l where l ? 'unallocatedItemId';
  if v_line->>'boothInfoUrl' is distinct from 'https://combined-wrapper.example/a1' then
    raise exception 'Unallocated line missing boothInfoUrl: %',v_line;
  end if;
  select l into strict v_line from jsonb_array_elements(v_report->'lines') l where l ? 'boothExpenseId';
  if v_line->>'boothInfoUrl' is distinct from 'https://edited-joined.example/a4' then
    raise exception 'Booth expense line missing boothInfoUrl: %',v_line;
  end if;

  -- 7. replace_event_map preserves single, joined, cleared, and relocated-booth info_url across map replacement and numberWidth changes.
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','relocate','items',jsonb_build_array(jsonb_build_object('taskId',v_task2,'version','4')),
    'boothCode','A-06'));
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','edit','items',jsonb_build_array(jsonb_build_object('taskId',v_task2,'version','5')),
    'boothInfoUrl','https://relocated-booth.example/a6'));
  perform public.add_event_map_template(v_team,v_event,v_template,2);
  perform public.replace_event_map(v_team,v_event,v_map1,v_map1_version,v_template,2,gen_random_uuid());
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_task1::text;
  if v_task_row->>'boothCode' is distinct from 'A-01'
    or v_task_row->>'boothInfoUrl' is distinct from 'https://combined-wrapper.example/a1' then
    raise exception 'Map replacement lost single booth info_url: %',v_task_row;
  end if;
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_task2::text;
  if v_task_row->>'boothCode' is distinct from 'A-06'
    or v_task_row->>'boothInfoUrl' is distinct from 'https://relocated-booth.example/a6' then
    raise exception 'Map replacement lost relocated booth info_url: %',v_task_row;
  end if;
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_task4::text;
  if v_task_row->>'boothCode' is distinct from 'A-04ab'
    or v_task_row->>'boothInfoUrl' is distinct from 'https://edited-joined.example/a4' then
    raise exception 'Map replacement lost joined booth info_url: %',v_task_row;
  end if;
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_imported_task::text;
  if v_task_row->>'boothCode' is distinct from 'A-03' or v_task_row->>'boothInfoUrl' is not null then
    raise exception 'Map replacement lost cleared booth info_url state: %',v_task_row;
  end if;

  -- Relocated booth without source_requests preserves info_url across numberWidth 1 -> 2 change (A-2 -> A-02).
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'boothId',v_booth_pad1,'customerName','Alice','priority','normal',
    'items',jsonb_build_array(pg_temp.info_url_item(v_task_pad,'Pad Book'))));
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','relocate','items',jsonb_build_array(jsonb_build_object('taskId',v_task_pad,'version','1')),
    'boothCode','A-2'));
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','edit','items',jsonb_build_array(jsonb_build_object('taskId',v_task_pad,'version','2')),
    'boothInfoUrl','https://relocated-pad.example/a2'));
  perform public.add_event_map_template(v_team,v_event,v_template_pad,2);
  perform public.replace_event_map(v_team,v_event,v_map_pad,v_map_pad_version,v_template_pad,2,gen_random_uuid());
  select t into strict v_task_row from public.list_demand_tasks(v_team,v_event) t where t->>'taskId'=v_task_pad::text;
  if v_task_row->>'boothCode' is distinct from 'A-02'
    or v_task_row->>'boothInfoUrl' is distinct from 'https://relocated-pad.example/a2' then
    raise exception 'Padding map replacement lost relocated booth info_url: %',v_task_row;
  end if;

  reset role;
end;
$$;

select 'ok: booth-info-url' as verification;
rollback;
