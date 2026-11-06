-- Run after map-drafts.sql as the database administrator. Fixtures roll back.
begin;
do $$
declare
  owner_user uuid := gen_random_uuid();
  lead_user uuid := gen_random_uuid();
  viewer_user uuid := gen_random_uuid();
  team_key uuid := gen_random_uuid();
  other_team uuid := gen_random_uuid();
  event_key uuid := gen_random_uuid();
  other_event uuid := gen_random_uuid();
  template_key uuid := gen_random_uuid();
  activity_key uuid := gen_random_uuid();
  lead_key uuid := gen_random_uuid();
  operation_key uuid := gen_random_uuid();
  image_hash text := repeat('a',64);
  template_path text := owner_user||'/'||team_key||'/template/'||image_hash;
  activity_path text := owner_user||'/'||team_key||'/'||event_key||'/'||image_hash;
  lead_path text := lead_user||'/'||team_key||'/'||event_key||'/'||image_hash;
  base_file jsonb := '{"format":"stallrun.map-template.v1","name":"Map","numbering":{"format":"hyphenated","numberWidth":2},"cells":[],"background":{"name":"map.png","width":1000,"height":500,"opacity":0.7}}';
  edited_file jsonb := jsonb_set(base_file,'{name}','"Revised map"');
  draft_location jsonb := jsonb_build_object('venueId',gen_random_uuid(),'venueName','Venue','hallId',gen_random_uuid(),'hallName','Hall');
  first_save jsonb;
  publication uuid;
begin
  if has_function_privilege('anon','public.list_map_drafts(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.save_map_draft(uuid,uuid,uuid,integer,jsonb,jsonb,text,uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.list_map_draft_versions(uuid,uuid,uuid)','EXECUTE')
    or has_table_privilege('authenticated','private.map_drafts','SELECT')
    or has_table_privilege('authenticated','private.map_draft_versions','SELECT')
    or not exists(select 1 from storage.buckets where id='stallrun-map-drafts' and not public
      and file_size_limit=8388608 and allowed_mime_types=array['image/png','image/jpeg','image/webp']) then
    raise exception 'The draft RPC grants or private image bucket are incorrect.';
  end if;

  insert into auth.users(id) values (owner_user),(lead_user),(viewer_user);
  insert into public.teams(id,name,created_by) values (team_key,'Draft test team',owner_user),(other_team,'Outside team',viewer_user);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (team_key,owner_user,'owner','Owner'),(team_key,lead_user,'member','Lead'),(team_key,viewer_user,'member','Viewer'),
    (other_team,viewer_user,'owner','Outside owner');
  insert into public.events(id,team_id,name) values (event_key,team_key,'Draft event'),(other_event,team_key,'Other event');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (team_key,event_key,lead_user,'lead'),(team_key,event_key,viewer_user,'viewer');

  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  set local role authenticated;
  begin
    perform public.save_map_draft(team_key,null,template_key,0,base_file,draft_location,image_hash,operation_key);
    raise exception 'Saved a reference to an image that was never uploaded.';
  exception when foreign_key_violation then null; end;
  if exists (select 1 from public.list_map_drafts(team_key,null)) then raise exception 'Failed save left a visible draft.'; end if;
  -- Real Storage validates bytes and MIME on upload. These are rollback-only metadata fixtures.
  insert into storage.objects(bucket_id,name,owner_id,metadata) values
    ('stallrun-map-drafts',template_path,owner_user::text,'{"size":1234,"mimetype":"image/png"}'),
    ('stallrun-map-drafts',activity_path,owner_user::text,'{"size":1234,"mimetype":"image/png"}');
  if not exists (select 1 from storage.objects where name=template_path) then raise exception 'Draft owner cannot read the image.'; end if;
  update storage.objects set metadata='{}'::jsonb where name=template_path;
  if found then raise exception 'Draft image can be overwritten.'; end if;
  begin
    delete from storage.objects where name=template_path;
    if found then raise exception 'Draft image can be deleted by the browser.'; end if;
  exception when insufficient_privilege then null; end;
  if not exists (select 1 from storage.objects where name=template_path) then raise exception 'Draft image was lost after attempted deletion.'; end if;
  begin
    insert into storage.objects(bucket_id,name,owner_id) values
      ('stallrun-map-drafts',owner_user||'/'||other_team||'/template/'||image_hash,owner_user::text);
    raise exception 'An upload crossed team boundaries.';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects(bucket_id,name,owner_id) values
      ('stallrun-map-drafts',owner_user||'/'||team_key||'/template/invalid-hash',owner_user::text);
    raise exception 'An upload bypassed the immutable image path format.';
  exception when insufficient_privilege then null; end;
  first_save := public.save_map_draft(team_key,null,template_key,0,base_file,draft_location,image_hash,operation_key);
  if first_save->>'revision' is distinct from '1' or first_save->>'image_hash' is distinct from image_hash
    or first_save->'location' is distinct from draft_location then raise exception 'First save did not return the saved draft.'; end if;
  perform public.save_map_draft(team_key,null,template_key,1,edited_file,draft_location,null,gen_random_uuid());
  if public.save_map_draft(team_key,null,template_key,0,base_file,draft_location,image_hash,operation_key) is distinct from first_save
    or (select array_agg(revision order by revision) from public.list_map_draft_versions(team_key,null,template_key)) is distinct from array[1,2]
    or not exists (select 1 from public.list_map_drafts(team_key,null) where id=template_key and revision=2 and file=edited_file) then
    raise exception 'Lost-response replay or draft version history failed.';
  end if;
  begin
    perform public.save_map_draft(team_key,null,template_key,0,edited_file,draft_location,image_hash,operation_key);
    raise exception 'The same operation accepted a different payload.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_map_draft(team_key,null,template_key,1,base_file,draft_location,null,gen_random_uuid());
    raise exception 'A stale browser overwrote the newest version.';
  exception when serialization_failure then null; end;
  begin
    perform public.save_map_draft(team_key,null,template_key,2,jsonb_set(base_file,'{numbering,numberWidth}','9'),null,null,gen_random_uuid());
    raise exception 'An invalid empty draft numbering rule was accepted.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_map_draft(team_key,null,template_key,2,jsonb_set(base_file,'{cells}',
      '[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0,"y":0,"width":0.5,"height":0.5}},
        {"id":"b","prefix":"A","number":1,"split":"single","geometry":{"x":0.5,"y":0,"width":0.5,"height":0.5}}]'),
      null,null,gen_random_uuid());
    raise exception 'A draft accepted repeated booth numbers.';
  exception when invalid_parameter_value then null; end;
  perform public.save_map_draft(team_key,event_key,activity_key,0,base_file,null,image_hash,gen_random_uuid());
  publication := public.reserve_map_draft_publication(team_key,event_key,activity_key,1);
  if publication is null or public.reserve_map_draft_publication(team_key,event_key,activity_key,1) is distinct from publication
    or exists (select 1 from public.list_map_drafts(team_key,null) where id=activity_key)
    or exists (select 1 from public.list_map_draft_versions(team_key,other_event,activity_key)) then
    raise exception 'Publication retry or the activity draft boundary failed.';
  end if;
  perform public.save_map_draft(team_key,event_key,activity_key,1,edited_file,null,image_hash,gen_random_uuid());
  if public.reserve_map_draft_publication(team_key,event_key,activity_key,2) is not distinct from publication then
    raise exception 'A new saved revision reused a previous publication operation.';
  end if;
  begin
    perform public.reserve_map_draft_publication(team_key,event_key,activity_key,1);
    raise exception 'A stale browser reserved publication.';
  exception when serialization_failure then null; end;

  -- A second authorized account sees only its own drafts and cannot access the other image.
  perform set_config('request.jwt.claims',jsonb_build_object('sub',lead_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',lead_user::text,true);
  if exists (select 1 from public.list_map_drafts(team_key,null)) or exists (select 1 from public.list_map_drafts(team_key,event_key))
    or exists (select 1 from public.list_map_draft_versions(team_key,event_key,activity_key))
    or exists (select 1 from storage.objects where name in (activity_path,template_path)) then
    raise exception 'A second activity manager read another account’s private draft data.';
  end if;
  begin
    insert into storage.objects(bucket_id,name,owner_id) values
      ('stallrun-map-drafts',owner_user||'/'||team_key||'/template/'||repeat('b',64),lead_user::text);
    raise exception 'A second manager uploaded under the owner’s path.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_map_drafts(team_key,other_event);
    raise exception 'A lead gained access to an unrelated event’s drafts.';
  exception when insufficient_privilege then null; end;
  insert into storage.objects(bucket_id,name,owner_id,metadata) values
    ('stallrun-map-drafts',lead_path,lead_user::text,'{"size":1234,"mimetype":"image/png"}');
  perform public.save_map_draft(team_key,event_key,lead_key,0,base_file,null,image_hash,gen_random_uuid());
  reset role;
  update public.event_members set status='revoked' where event_id=event_key and user_id=lead_user;
  set local role authenticated;
  if exists (select 1 from storage.objects where name=lead_path) then raise exception 'A revoked lead kept image access.'; end if;
  begin
    perform public.list_map_drafts(team_key,event_key);
    raise exception 'A revoked lead kept event draft access.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',viewer_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',viewer_user::text,true);
  begin
    perform public.save_map_draft(team_key,event_key,gen_random_uuid(),0,base_file,null,null,gen_random_uuid());
    raise exception 'A viewer saved a draft.';
  exception when insufficient_privilege then null; end;
  if exists (select 1 from storage.objects where name in (template_path,activity_path,lead_path)) then raise exception 'A viewer read a draft image.'; end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  if not exists (select 1 from public.list_map_draft_versions(team_key,null,template_key) draft_version where revision=1 and file=base_file and draft_version.image_hash=repeat('a',64))
    or not exists (select 1 from storage.objects where name=template_path) then raise exception 'Saved draft or image was lost after changing sessions.'; end if;
  reset role;
end;
$$;
rollback;
select 'Cloud map draft history, private immutable images, expected-revision writes, retries, publication reservation and account isolation passed. All fixtures rolled back.' as verification;
