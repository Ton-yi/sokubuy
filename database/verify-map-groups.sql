-- Run after the map groups migration as the administrator. All fixtures roll back.
begin;
do $$
declare
  owner_user uuid := gen_random_uuid();
  viewer_user uuid := gen_random_uuid();
  outsider_user uuid := gen_random_uuid();
  team_key uuid := gen_random_uuid();
  event_key uuid := gen_random_uuid();
  venue_key uuid := gen_random_uuid();
  draft_key uuid := gen_random_uuid();
  hall_key uuid := gen_random_uuid();
  legacy_hall uuid := gen_random_uuid();
  operation_key uuid;
  legacy_operation uuid := gen_random_uuid();
  saved jsonb;
  created jsonb;
  legacy jsonb;
  snapshot jsonb;
  groups jsonb := '[{"id":"east","name":"東の列","cellIds":["two","one"]},{"id":"west","name":"西の列","cellIds":["four","three"]}]';
  cells jsonb := '[
    {"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0,"y":0,"width":0.2,"height":0.4}},
    {"id":"two","prefix":"A","number":2,"split":"double","splitDirection":"anti-diagonal","splitReversed":true,"geometry":{"x":0.25,"y":0,"width":0.2,"height":0.4}},
    {"id":"three","prefix":"A","number":3,"split":"single","geometry":{"x":0.5,"y":0,"width":0.2,"height":0.4}},
    {"id":"four","prefix":"A","number":4,"split":"single","geometry":{"x":0.75,"y":0,"width":0.2,"height":0.4}}
  ]';
  rules jsonb := '{"format":"hyphenated","numberWidth":2}';
  file jsonb;
  changed_file jsonb;
  invalid_group jsonb;
  invalid_groups jsonb[] := array[
    'null'::jsonb, '{}'::jsonb, '[null]'::jsonb,
    '[{"id":"","name":"Row","cellIds":["one","two"]}]'::jsonb,
    '[{"id":"a","name":" ","cellIds":["one","two"]}]'::jsonb,
    '[{"id":"a","name":"Row","cellIds":[]}]'::jsonb,
    '[{"id":"a","name":"Row","cellIds":["one"]}]'::jsonb,
    '[{"id":"a","name":"Row","cellIds":["one","one"]}]'::jsonb,
    '[{"id":"a","name":"Row","cellIds":["one","missing"]}]'::jsonb,
    '[{"id":"a","name":"Row","cellIds":["one",2]}]'::jsonb,
    '[{"id":"a","name":"Row","cellIds":["one","two"],"groups":[]}]'::jsonb,
    '[{"id":"a","name":"Row","cellIds":["one","two"]},{"id":"a","name":"Other","cellIds":["three","four"]}]'::jsonb,
    '[{"id":"a","name":"Row","cellIds":["one","two"]},{"id":"b","name":"Other","cellIds":["two","three"]}]'::jsonb,
    '[{"id":"a","name":"Row","cellIds":["one","nested"]},{"id":"nested","name":"Other","cellIds":["three","four"]}]'::jsonb,
    '[{"id":"a","name":"Row","cellIds":["one","two:a"]}]'::jsonb
  ];
begin
  if to_regprocedure('public.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb)') is not null
    or has_function_privilege('anon','public.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb)','EXECUTE')
    or not has_function_privilege('authenticated','public.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','private.validate_event_map_groups(jsonb,jsonb)','EXECUTE') then
    raise exception 'Map group API signatures or grants are incorrect.';
  end if;
  file := jsonb_build_object('format','stallrun.map-template.v1','name','Grouped map','numbering',rules,'cells',cells,'groups',groups);
  changed_file := jsonb_set(file,'{groups,0,name}','"Renamed row"');
  -- Empty metadata is compatible with old files; nonempty groups cannot reference an empty draft.
  perform private.validate_map_draft_file(file - 'groups',null);
  perform private.validate_map_draft_file(jsonb_set(file,'{groups}','[]'),null);
  begin
    perform private.validate_map_draft_file(jsonb_set(file,'{cells}','[]'),null);
    raise exception 'Groups survived with no member cells.';
  exception when invalid_parameter_value then null; end;

  insert into auth.users(id) values (owner_user),(viewer_user),(outsider_user);
  insert into public.teams(id,name,created_by) values (team_key,'Group test team',owner_user);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (team_key,owner_user,'owner','Owner'),(team_key,viewer_user,'member','Viewer');
  insert into public.events(id,team_id,name) values (event_key,team_key,'Group test event');
  insert into public.event_members(team_id,event_id,user_id,role) values (team_key,event_key,viewer_user,'viewer');
  insert into public.venues(id,team_id,name) values (venue_key,team_key,'東京ビッグサイト');

  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  set local role authenticated;
  saved := public.save_map_draft(team_key,event_key,draft_key,0,file,null,null,gen_random_uuid());
  if saved->'file' is distinct from file then raise exception 'Groups were lost on draft save.'; end if;
  foreach invalid_group in array invalid_groups loop
    begin
      perform public.save_map_draft(team_key,event_key,draft_key,1,jsonb_set(file,'{groups}',invalid_group),null,null,gen_random_uuid());
      raise exception 'An invalid draft group was accepted: %',invalid_group;
    exception when invalid_parameter_value then null; end;
    begin
      perform public.publish_event_map(team_key,event_key,gen_random_uuid(),venue_key,hall_key,'東１２３','Grouped map',cells,rules,'{}',invalid_group);
      raise exception 'An invalid published group was accepted: %',invalid_group;
    exception when invalid_parameter_value then null; end;
  end loop;
  if exists (select 1 from public.halls where id=hall_key)
    or exists (select 1 from public.event_maps where team_id=team_key and event_id=event_key)
    or not exists(select 1 from public.list_map_drafts(team_key,event_key) d where d.id=draft_key and d.revision=1 and d.file=saved->'file') then
    raise exception 'Invalid groups caused partial draft or publication writes.';
  end if;
  perform public.save_map_draft(team_key,event_key,draft_key,1,changed_file,null,null,gen_random_uuid());
  if not exists(select 1 from public.list_map_draft_versions(team_key,event_key,draft_key) v where v.revision=1 and v.file->'groups'=groups)
    or not exists(select 1 from public.list_map_drafts(team_key,event_key) d where d.id=draft_key and d.revision=2 and d.file=changed_file) then
    raise exception 'Group edits did not preserve exact draft history.';
  end if;
  operation_key := public.reserve_map_draft_publication(team_key,event_key,draft_key,2);
  created := public.publish_event_map(team_key,event_key,operation_key,venue_key,hall_key,'東１２３','Grouped map',cells,rules,'{}',changed_file->'groups');
  if public.publish_event_map(team_key,event_key,operation_key,venue_key,hall_key,'東１２３','Grouped map',cells,rules,'{}',changed_file->'groups') is distinct from created then
    raise exception 'Group publication replay did not return the same map.';
  end if;
  begin
    perform public.publish_event_map(team_key,event_key,operation_key,venue_key,hall_key,'東１２３','Grouped map',cells,rules,'{}',groups);
    raise exception 'An operation ID accepted changed group metadata.';
  exception when invalid_parameter_value then null; end;
  select template_snapshot into snapshot from public.event_maps where id=(created->>'id')::uuid;
  if snapshot->'groups' is distinct from changed_file->'groups'
    or snapshot->'cells' is distinct from cells
    or (select count(*) from public.event_booths where team_id=team_key and event_id=event_key and event_map_id=(created->>'id')::uuid)<>5
    or (created->>'booth_count')::integer<>5
    or not exists(select 1 from public.template_versions t join public.event_maps m on m.team_id=t.team_id and m.template_version_id=t.id
      where m.id=(created->>'id')::uuid and t.groups=changed_file->'groups'
        and t.content_hash=encode(sha256(convert_to(snapshot::text,'UTF8')),'hex')) then
    raise exception 'Frozen group metadata, content hash or independent booth units differ.';
  end if;
  legacy := public.publish_event_map(team_key,event_key,legacy_operation,venue_key,legacy_hall,'東４５６','Legacy map',cells,rules);
  if public.publish_event_map(team_key,event_key,legacy_operation,venue_key,legacy_hall,'東４５６','Legacy map',cells,rules,'{}','[]') is distinct from legacy
    or exists(select 1 from public.event_maps where id=(legacy->>'id')::uuid and template_snapshot ? 'groups') then
    raise exception 'Legacy optional-argument calls or empty-group receipts changed.';
  end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',viewer_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',viewer_user::text,true);
  if not exists(select 1 from public.event_maps where id=(created->>'id')::uuid and template_snapshot->'groups'=changed_file->'groups') then
    raise exception 'An activity viewer could not read the frozen groups.';
  end if;
  begin
    perform public.list_map_drafts(team_key,event_key);
    raise exception 'A viewer read the owner group draft.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.publish_event_map(team_key,event_key,gen_random_uuid(),venue_key,gen_random_uuid(),'Other','Map',cells,rules,'{}',groups);
    raise exception 'A viewer published a map with groups.';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',outsider_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',outsider_user::text,true);
  if exists(select 1 from public.event_maps where team_id=team_key and event_id=event_key) then
    raise exception 'An outsider read the frozen group snapshot.';
  end if;
  reset role;
end;
$$;
set constraints all immediate;
rollback;
select 'Named group validation, cloud history, immutable publication metadata, unchanged booth units, replay hashes and member isolation passed. All fixtures rolled back.' as verification;
