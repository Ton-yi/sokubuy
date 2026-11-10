-- Run after event-maps.sql as the database administrator. All fixtures roll back.
begin;
do $$
declare
  owner_user uuid := gen_random_uuid();
  lead_user uuid := gen_random_uuid();
  viewer_user uuid := gen_random_uuid();
  other_user uuid := gen_random_uuid();
  team_key uuid := gen_random_uuid();
  other_team uuid := gen_random_uuid();
  event_key uuid := gen_random_uuid();
  second_event uuid := gen_random_uuid();
  closed_event uuid := gen_random_uuid();
  venue_key uuid := gen_random_uuid();
  second_venue uuid := gen_random_uuid();
  other_venue uuid := gen_random_uuid();
  hall_key uuid := gen_random_uuid();
  operation_key uuid := gen_random_uuid();
  pending_key uuid := gen_random_uuid();
  map_key uuid;
  second_venue_map jsonb;
  map_path text := team_key||'/'||event_key||'/'||operation_key;
  pending_path text := team_key||'/'||event_key||'/'||pending_key;
  created jsonb;
  other_map jsonb;
  cells jsonb := '[
    {"id":"one","prefix":"Ａ","number":1,"split":"single","geometry":{"x":0,"y":0,"width":0.3,"height":0.3}},
    {"id":"two","prefix":"ア","number":2,"split":"double","splitDirection":"diagonal","splitReversed":true,"geometry":{"x":0.4,"y":0.2,"width":0.5,"height":0.3}}
  ]';
  rules jsonb := '{"format":"hyphenated","numberWidth":2}';
  background jsonb := jsonb_build_object('name','map.png','width',1000,'height',500,'opacity',0.7,'path',map_path);
begin
  if has_function_privilege('anon','public.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb)','EXECUTE')
    or not has_function_privilege('authenticated','public.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb)','EXECUTE')
    or not exists(select 1 from storage.buckets where id='stallrun-event-maps' and not public
      and file_size_limit=8388608 and allowed_mime_types=array['image/png','image/jpeg','image/webp']) then
    raise exception 'Map publishing grants or private bucket are incorrect.';
  end if;

  insert into auth.users(id) values (owner_user),(lead_user),(viewer_user),(other_user);
  insert into public.teams(id,name,created_by) values (team_key,'Map test team',owner_user),(other_team,'Other map team',other_user);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (team_key,owner_user,'owner','Owner'),(team_key,lead_user,'member','Lead'),
    (team_key,viewer_user,'member','Viewer'),(other_team,other_user,'owner','Outsider');
  insert into public.venues(id,team_id,name) values (venue_key,team_key,'Venue'),(second_venue,team_key,'Second venue'),(other_venue,other_team,'Other venue');
  insert into public.events(id,team_id,name,status) values
    (event_key,team_key,'Map test event','draft'),(second_event,team_key,'Second test event','prepared'),
    (closed_event,team_key,'Closed test event','closed');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (team_key,event_key,viewer_user,'viewer'),(team_key,second_event,lead_user,'lead');

  -- These are transaction-local metadata fixtures. The hosted Storage API
  -- itself performs the binary upload and MIME check before normal use.
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  set local role authenticated;
  begin
    perform public.publish_event_map(team_key,event_key,operation_key,venue_key,hall_key,'Hall','Map',cells,rules,background);
    raise exception 'Accepted a missing image.';
  exception when foreign_key_violation then null; end;
  if exists (select 1 from public.halls where id=hall_key) then raise exception 'A failed publish retained a hall.'; end if;
  insert into storage.objects(bucket_id,name,owner_id,metadata) values
    ('stallrun-event-maps',map_path,owner_user::text,'{"size":1234,"mimetype":"image/png"}'),
    ('stallrun-event-maps',pending_path,owner_user::text,'{"size":1234,"mimetype":"image/png"}');
  if not exists (select 1 from storage.objects where name=pending_path) then raise exception 'Owner could not re-read a pending image.'; end if;

  begin
    perform public.publish_event_map(team_key,event_key,pending_key,other_venue,hall_key,'Hall','Map',cells,rules);
    raise exception 'Accepted a cross-team venue.';
  exception when foreign_key_violation then null; end;
  begin
    perform public.publish_event_map(team_key,closed_event,pending_key,venue_key,hall_key,'Hall','Map',cells,rules);
    raise exception 'Accepted a map in a closed event.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.publish_event_map(team_key,event_key,pending_key,venue_key,hall_key,'Hall','Map',
      jsonb_set(cells,'{1,geometry,x}','0.1'),rules);
    raise exception 'Accepted overlapping geometry.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.publish_event_map(team_key,event_key,pending_key,venue_key,hall_key,'Hall','Map',
      cells || jsonb_build_array(jsonb_set(jsonb_set(cells->0,'{id}','"duplicate"'),'{geometry,x}','0.4') ||
        '{"geometry":{"x":0.4,"y":0.7,"width":0.3,"height":0.3}}'::jsonb),rules);
    raise exception 'Accepted repeated normalized booth labels.';
  exception when invalid_parameter_value then null; end;

  created := public.publish_event_map(team_key,event_key,operation_key,venue_key,hall_key,'Hall','Map',cells,rules,background);
  map_key := (created->>'id')::uuid;
  if map_key is null or created->>'hall_id' is distinct from hall_key::text
    or created->>'revision' is distinct from '1' or (created->>'booth_count')::integer is distinct from 3 then
    raise exception 'Publish response did not identify the map, hall, revision and booth count.';
  end if;
  if public.publish_event_map(team_key,event_key,operation_key,venue_key,hall_key,'Hall','Map',cells,rules,background) is distinct from created
    or (select count(*) from public.event_maps where event_id=event_key)<>1
    or (select count(*) from public.event_changes where event_id=event_key)<>1
    or (select count(*) from public.operation_receipts where event_id=event_key)<>1 then
    raise exception 'The same operation did not replay the original result.';
  end if;
  begin
    perform public.publish_event_map(team_key,event_key,operation_key,venue_key,hall_key,'Hall','Changed',cells,rules,background);
    raise exception 'Accepted different content with a reused operation ID.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.publish_event_map(team_key,event_key,pending_key,venue_key,gen_random_uuid(),'Hall','Another map',cells,rules);
    raise exception 'Accepted a replacement for the same activity hall.';
  exception when unique_violation then null; end;

  if (select array_agg(normalized_booth_code collate "C" order by normalized_booth_code collate "C") from public.event_booths where event_map_id=map_key)
      is distinct from array['A-01','ア-02a','ア-02b']
    or (select geometry->'diagonal' from public.event_booths where event_map_id=map_key and normalized_booth_code='ア-02a')
      is distinct from '{"direction":"diagonal","part":1}'::jsonb
    or (select geometry->'diagonal' from public.event_booths where event_map_id=map_key and normalized_booth_code='ア-02b')
      is distinct from '{"direction":"diagonal","part":0}'::jsonb
    or (select template_snapshot->'background' from public.event_maps where id=map_key) is distinct from background
    or not exists (select 1 from public.get_venue_event_history(team_key,venue_key) where id=event_key) then
    raise exception 'Map did not preserve the background, booth codes, split layout and venue history.';
  end if;
  if not exists (select 1 from public.event_maps m where m.id=map_key
    and m.template_content_hash=encode(sha256(convert_to(m.template_snapshot::text,'UTF8')),'hex')) then
    raise exception 'The map content hash was not derived from the snapshot.';
  end if;

  second_venue_map := public.publish_event_map(team_key,event_key,gen_random_uuid(),second_venue,gen_random_uuid(),'Hall','Map',cells,rules);
  if second_venue_map->>'hall_id' is not distinct from created->>'hall_id' or second_venue_map->>'revision' is distinct from '2'
    or (select count(*) from public.event_maps where event_id=event_key)<>2
    or (select count(distinct id) from public.event_booths where event_id=event_key and normalized_booth_code='A-01')<>2
    or not exists (select 1 from public.get_venue_event_history(team_key,second_venue) where id=event_key) then
    raise exception 'One event could not keep independent snapshots for the same hall name and booth code at two venues.';
  end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',lead_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',lead_user::text,true);
  other_map := public.publish_event_map(team_key,second_event,gen_random_uuid(),venue_key,gen_random_uuid(),'Hall','Second map',cells,rules,
    background - 'path');
  if other_map->>'id' is not distinct from created->>'id' or other_map->>'hall_id' is distinct from created->>'hall_id'
    or (select count(*) from public.halls where venue_id=venue_key)<>1 then
    raise exception 'The second activity did not get an independent map in the same cloud hall.';
  end if;
  if exists (select 1 from public.event_maps where id=map_key) or exists (select 1 from public.event_booths where event_map_id=map_key)
    or exists (select 1 from public.map_templates where event_id=event_key)
    or exists (select 1 from public.template_versions tv where tv.background->>'path'=map_path)
    or exists (select 1 from storage.objects where name=map_path) then
    raise exception 'An unrelated team member could read the other activity’s map.';
  end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',viewer_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',viewer_user::text,true);
  if not exists (select 1 from public.event_maps where id=map_key)
    or (select count(*) from public.event_booths where event_map_id=map_key)<>3
    or not exists (select 1 from storage.objects where name=map_path)
    or exists (select 1 from storage.objects where name=pending_path) then
    raise exception 'An active viewer could not read the published map, or could read a pending image.';
  end if;
  begin
    perform public.publish_event_map(team_key,event_key,gen_random_uuid(),venue_key,gen_random_uuid(),'Hall 2','Map',cells,rules);
    raise exception 'A viewer published an activity map.';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects(bucket_id,name,owner_id) values
      ('stallrun-event-maps',team_key||'/'||event_key||'/'||gen_random_uuid(),viewer_user::text);
    raise exception 'A viewer uploaded an activity image.';
  exception when insufficient_privilege then null; end;

  reset role;
  begin
    insert into public.event_booths(team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
      values (team_key,event_key,map_key,'extra','A-99','{"x":0,"y":0,"width":0.3,"height":0.3}');
    raise exception 'Accepted a booth that did not exist in the snapshot.';
  exception when check_violation then null; end;
  begin
    update public.event_maps set name='Changed' where id=map_key;
    raise exception 'Accepted an update to the published map.';
  exception when check_violation then null; end;
  update public.event_members set status='revoked' where event_id=event_key and user_id=viewer_user;
  set local role authenticated;
  if exists (select 1 from public.event_maps where id=map_key) or exists (select 1 from storage.objects where name=map_path) then
    raise exception 'A revoked viewer could still read the map or image.';
  end if;
  reset role;
end;
$$;
set constraints all immediate;
rollback;
select 'Map publication, multiple venues, exact geometry, private image access, activity isolation and venue history passed. All fixtures rolled back.' as verification;
