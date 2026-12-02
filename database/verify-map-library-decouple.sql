-- Run as the migration owner. Public RPC calls run as authenticated with fixture JWTs.
begin;
set local lock_timeout='5s';
set local statement_timeout='90s';

create function pg_temp.map_check(ok boolean,message text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'Map library verification failed: %',message; end if;
end;
$$;
create function pg_temp.map_actor(actor uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
end;
$$;
grant execute on function pg_temp.map_check(boolean,text),pg_temp.map_actor(uuid) to authenticated;

-- Seed the original published representation without invoking the new copy code.
create function pg_temp.published_version(t uuid,template uuid,revision integer,f jsonb,bg jsonb) returns uuid language plpgsql as $$
declare
  version_id uuid;
  units jsonb:=private.derive_event_map_units(f->'cells',f->'numbering');
  snapshot jsonb:=private.event_map_snapshot_json(1,f->'cells',units,f->'numbering',bg,f->'groups',f->'zoomRule',f->'labelStyle');
begin
  insert into public.template_versions(team_id,template_id,version,status,cells,units,rules,background,
      groups,zoom_rule,label_style,content_hash,published_at)
    values(t,template,revision,'published',f->'cells',units,f->'numbering',bg,f->'groups',f->'zoomRule',f->'labelStyle',
      encode(sha256(convert_to(snapshot::text,'UTF8')),'hex'),now()) returning id into version_id;
  return version_id;
end;
$$;
create function pg_temp.legacy_publication(t uuid,e uuid,h uuid,f jsonb,bg jsonb) returns uuid language plpgsql as $$
declare
  template_id uuid;
  version_id uuid;
  map_id uuid;
begin
  insert into public.map_templates(team_id,event_id,hall_id,name) values(t,e,h,f->>'name') returning id into template_id;
  version_id:=pg_temp.published_version(t,template_id,1,f,bg);
  insert into public.event_maps(team_id,event_id,hall_id,event_day,template_version_id,name)
    values(t,e,h,null,version_id,f->>'name') returning id into map_id;
  insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
    select t,e,map_id,u->>'cellId',u->>'suffix',u->>'code',u->'hitArea' from public.template_versions tv,
      jsonb_array_elements(tv.units) u where tv.id=version_id;
  return map_id;
end;
$$;

do $$
declare
  v_proc regprocedure;
  v_owner uuid:=gen_random_uuid();
  v_lead uuid:=gen_random_uuid();
  v_viewer uuid:=gen_random_uuid();
  v_member uuid:=gen_random_uuid();
  v_outsider uuid:=gen_random_uuid();
  v_actor uuid;
  v_team uuid:=gen_random_uuid();
  v_other_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_legacy_event uuid:=gen_random_uuid();
  v_early_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_other_hall uuid:=gen_random_uuid();
  v_day date:=date '2099-07-04';
  v_template uuid:=gen_random_uuid();
  v_team_source uuid:=gen_random_uuid();
  v_wrong_target uuid:=gen_random_uuid();
  v_stray_draft uuid:=gen_random_uuid();
  v_hash text:=repeat('a',64);
  v_bridge_hash text:=repeat('b',64);
  v_path text:=v_team||'/'||v_team||'/template/'||v_hash;
  v_event_path text:=v_team||'/'||v_team||'/'||v_early_event||'/'||v_bridge_hash;
  v_team_path text:=v_team||'/'||v_team||'/template/'||v_bridge_hash;
  v_legacy_path text:=v_team||'/'||v_early_event||'/'||gen_random_uuid();
  v_large_path text:=v_team||'/'||v_team||'/template/'||repeat('c',64);
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Venue','hallId',v_hall,'hallName','East');
  v_file jsonb:='{
    "format":"stallrun.map-template.v1","name":"Library original",
    "numbering":{"format":"hyphenated","numberWidth":2,"splitNumbering":"increment"},
    "cells":[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
             {"id":"b","prefix":"A","number":2,"split":"single","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}}],
    "groups":[{"id":"row","name":"First row","cellIds":["a","b"]}],
    "zoomRule":{"mode":"percent","percent":125},"labelStyle":{"showPrefix":true,"fontScale":1,"mode":"auto","splitZoom":1.5},
    "background":{"name":"large.webp","width":12288,"height":10000,"opacity":0.75}
  }';
  v_edit jsonb:=jsonb_set(jsonb_set(v_file,'{name}','"Activity edit"'),'{cells,0,geometry,x}','0.15');
  v_other_file jsonb:=jsonb_set(v_file,'{name}','"Second library template"');
  v_apply_op uuid:=gen_random_uuid();
  v_replace_op uuid:=gen_random_uuid();
  v_ensure_op uuid:=gen_random_uuid();
  v_save_op uuid:=gen_random_uuid();
  v_map uuid;
  v_version uuid;
  v_west_map uuid;
  v_legacy_apply_op uuid:=gen_random_uuid();
  v_expected_revision integer;
  v_receipt_draft uuid:=gen_random_uuid();
  v_receipt_map uuid;
  v_legacy_result jsonb;
  v_recovered_draft uuid;
  v_draft_count integer;
  v_draft_before jsonb;
  v_history_before jsonb;
  v_activity uuid;
  v_legacy_map uuid;
  v_early_map uuid;
  v_early_draft uuid;
  v_legacy_draft uuid;
  v_new_team uuid;
  v_booth uuid;
  v_request uuid;
  v_booths jsonb;
  v_request_row jsonb;
  v_legacy_map_row jsonb;
  v_first jsonb;
  v_result jsonb;
  v_row jsonb;
  v_snapshot jsonb;
  v_other_state jsonb;
begin
  -- Invoker wrappers need EXECUTE on the matching private RPC implementations.
  foreach v_proc in array array[
    'public.ensure_activity_map_template(uuid,uuid,uuid,date,uuid,text,text)'::regprocedure,
    'private.ensure_activity_map_template(uuid,uuid,uuid,date,uuid,text,text)'::regprocedure,
    'public.apply_activity_map_copy_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date)'::regprocedure,
    'private.apply_activity_map_copy_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date)'::regprocedure,
    'public.save_activity_map_to_team_library(uuid,uuid,text,uuid,integer,text,uuid,integer,text,uuid,text,text,uuid)'::regprocedure,
    'private.save_activity_map_to_team_library(uuid,uuid,text,uuid,integer,text,uuid,integer,text,uuid,text,text,uuid)'::regprocedure
  ] loop
    perform pg_temp.map_check(has_function_privilege('authenticated',v_proc,'EXECUTE')
      and not has_function_privilege('anon',v_proc,'EXECUTE') and not has_function_privilege('public',v_proc,'EXECUTE')
      and not has_function_privilege('service_role',v_proc,'EXECUTE'),'RPC grants for '||v_proc);
  end loop;
  foreach v_proc in array array[
    'private.activity_map_receipt_revision(uuid,uuid,uuid,uuid)'::regprocedure,
    'private.apply_activity_map_for_day_impl(uuid,uuid,uuid,uuid,integer,integer,uuid,date,boolean)'::regprocedure,
    'private.reconstruct_map_template_file(text,public.template_versions)'::regprocedure,
    'private.map_library_image_available(text,text,uuid)'::regprocedure,
    'private.map_library_hall_location(uuid,uuid,boolean)'::regprocedure,
    'private.copy_activity_map_version(uuid,uuid,uuid,date,uuid,jsonb,jsonb,text,text,uuid,uuid,timestamptz)'::regprocedure,
    'private.event_map_configuration_row(private.event_map_halls)'::regprocedure,
    'private.event_map_replacement_source(public.event_maps,uuid,integer)'::regprocedure,
    'private.guard_active_replacement_template()'::regprocedure,
    'private.current_activity_map_sources(uuid,uuid)'::regprocedure
  ] loop
    perform pg_temp.map_check(not has_function_privilege('authenticated',v_proc,'EXECUTE')
      and not has_function_privilege('anon',v_proc,'EXECUTE') and not has_function_privilege('public',v_proc,'EXECUTE')
      and not has_function_privilege('service_role',v_proc,'EXECUTE'),'internal helper grants for '||v_proc);
  end loop;

  insert into auth.users(id) values(v_owner),(v_lead),(v_viewer),(v_member),(v_outsider);
  insert into public.teams(id,name,created_by) values(v_team,'Map copy fixtures',v_owner),(v_other_team,'Unrelated team',v_outsider);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values
    (v_team,v_owner,'owner','member','Owner'),(v_team,v_lead,'member','event_guest','Activity lead'),
    (v_team,v_viewer,'member','event_guest','Viewer'),(v_team,v_member,'member','member','Member'),
    (v_other_team,v_outsider,'owner','member','Other owner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Activity copy'),
    (v_legacy_event,v_team,'Historical application'),(v_early_event,v_team,'Historical upload');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_lead,'lead'),(v_team,v_event,v_viewer,'viewer');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East'),(v_other_hall,v_team,v_venue,'West');

  insert into private.media_objects(logical_bucket,logical_path,provider,storage_bucket,object_key,
    owner_id,team_id,event_id,mime_type,byte_size,sha256,status)
    values('stallrun-map-drafts',v_path,'s3','fixture',v_path,v_owner,v_team,null,'image/webp',15728640,v_hash,'ready'),
          ('stallrun-map-drafts',v_event_path,'s3','fixture',v_event_path,v_owner,v_team,v_early_event,'image/webp',20971520,v_bridge_hash,'ready');
  insert into storage.objects(bucket_id,name,owner_id,metadata) values
    ('stallrun-event-maps',v_legacy_path,v_owner::text,'{"size":15728640,"mimetype":"image/webp"}'),
    ('stallrun-map-drafts',v_large_path,v_owner::text,'{"size":20971521,"mimetype":"image/png"}');
  begin
    perform private.validate_map_draft_file(jsonb_set(v_file,'{background,width}','16384'),v_location);
    raise exception 'Accepted more than 128 MP.';
  exception when invalid_parameter_value then null; end;

  set local role authenticated;
  perform pg_temp.map_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day+1],0);
  begin
    perform public.save_map_draft(v_team,null,gen_random_uuid(),0,v_file,v_location,repeat('c',64),gen_random_uuid(),v_large_path);
    raise exception 'Accepted an oversized Storage object.';
  exception when foreign_key_violation then null; end;
  perform public.save_map_draft(v_team,null,v_template,0,v_file,v_location,v_hash,gen_random_uuid(),v_path);
  perform public.save_map_draft(v_team,null,v_team_source,0,v_other_file,v_location,v_hash,gen_random_uuid(),v_path);
  perform public.save_map_draft(v_team,null,v_wrong_target,0,v_file-'background',
    v_location||jsonb_build_object('hallId',v_other_hall,'hallName','West'),null,gen_random_uuid());
  -- New activity copies use current names, even when the library revision predates a rename.
  perform public.save_map_hall(v_team,v_venue,v_hall,1,'East renamed',gen_random_uuid());
  v_location:=jsonb_set(v_location,'{hallName}','"East renamed"');
  perform pg_temp.map_actor(v_lead);
  v_first:=public.apply_activity_map_copy_for_day(v_team,v_event,v_hall,v_template,1,0,v_apply_op,v_day);
  v_activity:=(v_first->>'draft_id')::uuid;
  v_map:=(v_first->>'published_map_id')::uuid;
  perform pg_temp.map_check(v_activity<>v_template and v_first @> '{"draft_revision":1,"published_draft_revision":1,
    "source_template_id":null,"source_template_revision":null,"source_template_name":null,"source_applied_at":null,"booth_count":2}'
    and v_first->'draft' @> jsonb_build_object('id',v_activity,'event_id',v_event,'source_template_id',null,
      'file',v_file,'location',v_location,'image_path',v_path),'detached apply and decoder contract');
  perform pg_temp.map_check(public.apply_activity_map_copy_for_day(v_team,v_event,v_hall,v_template,1,0,v_apply_op,v_day)=v_first,
    'exact apply replay');
  begin
    perform public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,v_apply_op,v_day);
    raise exception 'Legacy apply replayed a copy response.';
  exception when invalid_parameter_value then null; end;
  select template_version_id,template_snapshot into strict v_version,v_snapshot from public.event_maps where id=v_map;
  select jsonb_object_agg(normalized_booth_code,id) into v_booths from public.event_booths where event_map_id=v_map;
  v_booth:=(v_booths->>'A-01')::uuid;
  perform pg_temp.map_check(v_booth is not null and v_booths ? 'A-02' and v_snapshot->'cells'=v_file->'cells'
    and v_snapshot#>>'{background,path}'=v_path,'published booths and large S3 background');
  reset role;
  perform pg_temp.map_check(not exists(select 1 from private.activity_map_templates where team_id=v_team and event_id=v_event),
    'application created a legacy library pin');
  insert into public.source_requests(team_id,event_id,event_booth_id,requested_booth_code,item_name,quantity_requested,payload_hash)
    values(v_team,v_event,v_booth,'A-01','Existing request',1,repeat('0',64)) returning id into v_request;
  select to_jsonb(s) into strict v_request_row from public.source_requests s where id=v_request;

  set local role authenticated;
  perform pg_temp.map_actor(v_owner);
  perform public.save_map_draft(v_team,null,v_template,1,v_other_file,v_location,v_hash,gen_random_uuid(),v_path);
  v_result:=public.delete_team_map_asset(v_team,'template',v_template,2,gen_random_uuid());
  perform pg_temp.map_check(v_result->'removed'='true' and exists(select 1 from public.event_maps
    where id=v_map and template_version_id=v_version and template_snapshot=v_snapshot),'library update/archive changed the live map');
  select to_jsonb(c) into strict v_row from public.list_event_map_configuration_for_days(v_team,v_event) c where c.event_day=v_day;
  perform pg_temp.map_check(v_row @> jsonb_build_object('draft_id',v_activity,'draft_revision',1,'published_draft_revision',1,
    'published_map_id',v_map,'source_template_id',null) and v_row->'draft'->'file'=v_file,'active draft after library archive');
  perform pg_temp.map_check(exists(select 1 from public.list_event_map_configuration(v_team,v_event) c
    where c.draft_id=v_activity and c.published_map_id=v_map),'single-day compatible configuration');
  perform pg_temp.map_check(exists(select 1 from public.list_applied_activity_map_templates(v_team,v_event) a
    where a.event_day=v_day and a.published and a.template @> jsonb_build_object('id',v_activity,'event_id',v_event,'revision',1)),
    'independent template in applied list');

  perform public.save_map_draft(v_team,v_event,v_activity,1,v_edit,v_location,v_hash,gen_random_uuid(),v_path);
  perform pg_temp.map_check(exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event)
    where draft_id=v_activity and draft_revision=2 and published_draft_revision=1)
    and exists(select 1 from public.list_applied_activity_map_templates(v_team,v_event) a where a.template->'file'=v_edit)
    and exists(select 1 from public.event_maps where id=v_map and template_snapshot=v_snapshot),'editing leaves published revision at 1');
  reset role;
  perform pg_temp.map_check(exists(select 1 from private.map_drafts where (team_id,id,revision)=(v_team,v_template,2)
    and archived_at is not null) and exists(select 1 from private.map_draft_versions where (team_id,draft_id,revision)=(v_team,v_template,2)
    and file=v_other_file),'activity edit changed the archived library template');

  set local role authenticated;
  v_result:=public.preview_event_map_replacement(v_team,v_event,v_map,v_activity,2);
  perform pg_temp.map_check(v_result @> '{"blocked":[],"matched_count":1}' and v_result->>'template_version_id'=v_version::text,
    'unpinned activity revision preview');
  v_result:=public.replace_event_map(v_team,v_event,v_map,v_version,v_activity,2,v_replace_op);
  perform pg_temp.map_check(v_result @> jsonb_build_object('id',v_map,'draft_id',v_activity,'draft_revision',2)
    and public.replace_event_map(v_team,v_event,v_map,v_version,v_activity,2,v_replace_op)=v_result,'activity replacement and replay');
  select template_version_id,template_snapshot into strict v_version,v_snapshot from public.event_maps where id=v_map;
  perform pg_temp.map_check(v_snapshot#>>'{background,bucket}'='stallrun-map-drafts' and v_snapshot#>>'{background,path}'=v_path
    and v_snapshot->'cells'=v_edit->'cells' and v_snapshot->'zoomRule'=v_edit->'zoomRule' and v_snapshot->'labelStyle'=v_edit->'labelStyle'
    and exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) c where c.draft_id=v_activity
      and c.published_draft_revision=2 and c.source_template_id is null),'S3 hot update without an event upload');

  v_result:=public.replace_event_map(v_team,v_event,v_map,v_version,v_team_source,1,gen_random_uuid());
  select to_jsonb(c) into strict v_row from public.list_event_map_configuration_for_days(v_team,v_event) c where c.event_day=v_day;
  perform pg_temp.map_check(v_result @> jsonb_build_object('draft_id',v_activity,'draft_revision',3)
    and v_row @> '{"draft_revision":3,"published_draft_revision":3,"source_template_id":null,
      "source_template_revision":null,"source_template_name":null,"source_applied_at":null}'
    and v_row->'draft' @> jsonb_build_object('file',v_other_file,'created_by',v_lead,'saved_by',v_owner,'source_template_id',null),
    'team replacement appends to the same independent draft');
  reset role;
  perform pg_temp.map_check(v_booths=(select jsonb_object_agg(normalized_booth_code,id) from public.event_booths where event_map_id=v_map)
    and v_request_row=(select to_jsonb(s) from public.source_requests s where id=v_request)
    and exists(select 1 from private.event_map_replacements where map_id=v_map and source_template_id=v_activity and source_template_revision=2)
    and exists(select 1 from private.event_map_replacements where map_id=v_map and source_template_id=v_activity and source_template_revision=3)
    and not exists(select 1 from private.activity_map_templates where team_id=v_team and event_id=v_event),
    'booth IDs, existing request and replacement provenance');
  perform pg_temp.map_actor(v_viewer);
  perform pg_temp.map_check(not private.map_asset_capability(v_team,null,'read') and private.map_asset_capability(v_team,v_event,'read')
    and not private.map_asset_capability(v_team,v_event,'write') and private.can_access_map_draft_image(v_path)
    and private.media_allowed('stallrun-map-drafts',v_path,false,v_owner::text),'read-only event guest can read the detached image');
  set local role authenticated;
  perform pg_temp.map_check(public.media_authorize_reads('stallrun-map-drafts',array[v_path])#>>'{objects,0,logical_path}'=v_path,
    'guest media authorization');
  reset role;

  -- Reproduce both historical layouts. The insert trigger normally creates a hall row.
  perform pg_temp.map_actor(v_owner);
  v_legacy_map:=pg_temp.legacy_publication(v_team,v_legacy_event,v_hall,v_other_file,
    v_other_file->'background'||jsonb_build_object('path',v_path,'bucket','stallrun-map-drafts'));
  select to_jsonb(m) into strict v_legacy_map_row from public.event_maps m where m.id=v_legacy_map;
  update private.event_map_halls set applied_template_id=v_team_source,applied_template_revision=1,applied_template_at=now()
    where (team_id,event_id,hall_id)=(v_team,v_legacy_event,v_hall);
  v_early_map:=pg_temp.legacy_publication(v_team,v_early_event,v_hall,v_file,
    v_file->'background'||jsonb_build_object('path',v_legacy_path));
  delete from private.event_map_halls where (team_id,event_id,hall_id)=(v_team,v_early_event,v_hall);

  set local role authenticated;
  perform pg_temp.map_check(exists(select 1 from public.list_applied_activity_map_templates(v_team,v_legacy_event) a
    where a.published and a.template @> jsonb_build_object('id',v_team_source,'event_id',null,'revision',1)),
    'legacy applied list returns the team snapshot');
  perform public.save_map_draft(v_team,v_legacy_event,v_stray_draft,0,v_edit,v_location,v_hash,gen_random_uuid(),v_path);
  perform pg_temp.map_check(exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_legacy_event) c
    where c.draft_id is null and c.source_template_id=v_team_source and c.published_map_id=v_legacy_map),
    'saving an unrelated activity draft preserves the legacy applied configuration');
  v_first:=public.ensure_activity_map_template(v_team,v_legacy_event,v_hall,null,v_ensure_op);
  v_legacy_draft:=(v_first->>'draft_id')::uuid;
  perform pg_temp.map_check(v_legacy_draft not in (v_stray_draft,v_team_source)
    and v_first @> jsonb_build_object('draft_revision',1,'published_draft_revision',1,'source_template_id',null,'published_map_id',v_legacy_map)
    and v_first->'draft' @> jsonb_build_object('event_id',v_legacy_event,'file',v_other_file,'location',v_location)
    and public.ensure_activity_map_template(v_team,v_legacy_event,v_hall,null,v_ensure_op)=v_first
    and public.ensure_activity_map_template(v_team,v_legacy_event,v_hall,null,gen_random_uuid())=v_first,
    'on-demand copy, exact receipt and fresh-operation no-op');
  reset role;
  perform pg_temp.map_check(exists(select 1 from private.event_map_halls where draft_id=v_legacy_draft
    and applied_template_id is null and applied_template_revision is null and applied_template_at is null),'removed legacy association');

  -- Legacy drafts with an explicit source must agree with their nested draft, even when published.
  set local role authenticated;
  perform public.save_map_draft(v_team,v_legacy_event,v_legacy_draft,1,v_edit,v_location,v_hash,gen_random_uuid(),v_path);
  reset role;
  update private.map_drafts set source_template_id=v_team_source,source_template_revision=1,source_applied_at=now()
    where (team_id,id)=(v_team,v_legacy_draft);
  update private.event_map_halls set published_draft_revision=null,published_version_id=null where draft_id=v_legacy_draft;
  -- Neither an out-of-range number nor a well-formed but missing revision proves a publication.
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    select v_team,gen_random_uuid(),v_owner,'apply_activity_map_for_day',v_legacy_event,
      jsonb_build_object('sourceId',v_legacy_draft,'sourceRevision',bad_revision),
      jsonb_build_object('published_map_id',v_legacy_map)
    from unnest(array['999999999999999999999','3','01']) as bad_revision;
  set local role authenticated;
  select to_jsonb(c) into strict v_row from public.list_event_map_configuration_for_days(v_team,v_legacy_event) c;
  perform pg_temp.map_check(v_row @> jsonb_build_object('source_template_id',v_team_source,'source_template_revision',1,
    'source_template_name',v_other_file->>'name') and v_row->'source_applied_at'=v_row#>'{draft,source_applied_at}'
    and v_row->'source_template_id'=v_row#>'{draft,source_template_id}','legacy draft decoder contract');
  v_other_state:=public.ensure_activity_map_template(v_team,v_legacy_event,v_hall,null,gen_random_uuid());
  perform pg_temp.map_check(v_other_state @> jsonb_build_object('draft_id',v_legacy_draft,'draft_revision',2,'published_draft_revision',null,
    'source_template_id',null,'source_template_revision',null,'source_template_name',null,'source_applied_at',null),
    'detaching keeps the unpublished edit and leaves the unknown publication revision null');

  begin
    perform public.ensure_activity_map_template(v_team,v_early_event,v_hall,null,v_ensure_op);
    raise exception 'Replayed ensure_operation for a different activity.';
  exception when invalid_parameter_value then null; end;
  v_ensure_op:=gen_random_uuid();
  begin
    perform public.ensure_activity_map_template(v_team,v_early_event,v_hall,null,v_ensure_op);
    raise exception 'Detached an early publication without migrating its raster.';
  exception when foreign_key_violation then
    perform pg_temp.map_check(sqlerrm='Migrate the legacy event map background before detaching.','legacy upload requirement');
  end;
  v_result:=public.ensure_activity_map_template(v_team,v_early_event,v_hall,null,v_ensure_op,v_bridge_hash,v_event_path);
  v_early_draft:=(v_result->>'draft_id')::uuid;
  perform pg_temp.map_check(v_result @> jsonb_build_object('draft_revision',1,'published_draft_revision',1,
    'source_template_id',null,'published_map_id',v_early_map) and v_result->'draft'->'file'=v_file
    and v_result->'draft' @> jsonb_build_object('event_id',v_early_event,'image_hash',v_bridge_hash,'image_path',v_event_path),
    'reconstruct full file and adopt migrated 20 MiB S3 image');
  begin
    perform public.ensure_activity_map_template(v_team,v_event,v_other_hall,v_day,gen_random_uuid());
    raise exception 'Detached an empty hall.';
  exception when foreign_key_violation then null; end;

  perform pg_temp.map_actor(v_lead);
  perform pg_temp.map_check(public.get_map_asset_capabilities(v_team,v_event) @> '{"canEditActivity":true,"canEditTemplates":false}',
    'event guest lead has activity-only write access');
  foreach v_actor in array array[v_lead,v_member,v_outsider] loop
    perform pg_temp.map_actor(v_actor);
    begin
      perform public.save_activity_map_to_team_library(v_team,v_event,'activity_draft',v_activity,3,'create_new',
        null,0,'Unauthorized copy',gen_random_uuid());
      raise exception 'Unauthorized reverse save by %.',v_actor;
    exception when insufficient_privilege then
      if v_actor=v_lead then
        perform pg_temp.map_check(sqlerrm='Team map library write permission is required.','lead must reach team permission check');
      end if;
    end;
  end loop;
  perform pg_temp.map_actor(v_owner);
  begin
    perform public.save_activity_map_to_team_library(v_team,v_early_event,'activity_draft',v_early_draft,1,'create_new',
      null,0,'  Saved to team  ',v_save_op);
    raise exception 'Reused an event-scoped image in the team library.';
  exception when foreign_key_violation then null; end;
  reset role;
  insert into private.media_objects(logical_bucket,logical_path,provider,storage_bucket,object_key,
    owner_id,team_id,mime_type,byte_size,sha256,status)
    values('stallrun-map-drafts',v_team_path,'s3','fixture',v_team_path,v_owner,v_team,'image/webp',20971520,v_bridge_hash,'ready');
  insert into private.hall_map_background_removals(team_id,hall_id,image_hash) values(v_team,v_hall,v_bridge_hash);

  set local role authenticated;
  v_first:=public.save_activity_map_to_team_library(v_team,v_early_event,'activity_draft',v_early_draft,1,'create_new',
    null,0,'  Saved to team  ',v_save_op,v_bridge_hash,v_team_path);
  v_new_team:=(v_first->>'id')::uuid;
  perform pg_temp.map_check(v_new_team<>v_early_draft and v_first @> jsonb_build_object('event_id',null,'revision',1,
    'source_template_id',null,'image_hash',v_bridge_hash,'image_path',v_team_path,'location',v_location)
    and v_first->'file'=jsonb_set(v_file,'{name}','"Saved to team"')
    and public.save_activity_map_to_team_library(v_team,v_early_event,'activity_draft',v_early_draft,1,'create_new',
      null,0,'  Saved to team  ',v_save_op,v_bridge_hash,v_team_path)=v_first,'reverse save with explicit team image and exact replay');
  perform pg_temp.map_check(exists(select 1 from public.list_hall_map_backgrounds(v_team,v_hall)
    where image_hash=v_bridge_hash and image_path=v_team_path),'restored hall background in library');
  begin
    perform public.save_activity_map_to_team_library(v_team,v_early_event,'activity_draft',v_early_draft,1,'create_new',
      null,0,'Another name',v_save_op,v_bridge_hash,v_team_path);
    raise exception 'Accepted a reused reverse save ID with different content.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_activity_map_to_team_library(v_team,v_early_event,'activity_draft',v_early_draft,1,'create_new',
      v_new_team,0,'Duplicate',gen_random_uuid());
    raise exception 'Creating a duplicate library ID succeeded.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_activity_map_to_team_library(v_team,v_early_event,'activity_draft',v_early_draft,1,'create_new',
      null,0,'Wrong image',gen_random_uuid(),v_hash,v_path);
    raise exception 'Bridged a different image hash.';
  exception when invalid_parameter_value then null; end;

  -- Overwrite a team template which was previously copied to another activity.
  v_result:=public.save_activity_map_to_team_library(v_team,v_early_event,'activity_draft',v_early_draft,1,
    'overwrite_existing',v_team_source,1,'Updated team template',gen_random_uuid());
  perform pg_temp.map_check(v_result @> jsonb_build_object('id',v_team_source,'revision',2,'image_path',v_team_path,'event_id',null)
    and exists(select 1 from public.list_map_draft_versions(v_team,null,v_team_source) where revision=1 and file=v_other_file)
    and exists(select 1 from public.list_map_draft_versions(v_team,null,v_team_source) where revision=2 and file=v_result->'file'),
    'overwrite preserved prior library revision and reused default team path');
  begin
    perform public.save_activity_map_to_team_library(v_team,v_event,'activity_draft',v_activity,3,'overwrite_existing',
      v_team_source,1,'Stale',gen_random_uuid());
    raise exception 'Accepted stale target revision.';
  exception when serialization_failure then null; end;
  begin
    perform public.save_activity_map_to_team_library(v_team,v_event,'activity_draft',v_activity,3,'overwrite_existing',
      v_wrong_target,1,'Wrong hall',gen_random_uuid());
    raise exception 'Overwrote a template for another hall.';
  exception when invalid_parameter_value then null; end;
  perform pg_temp.map_check(public.ensure_activity_map_template(v_team,v_legacy_event,v_hall,null,gen_random_uuid())=v_other_state
    and v_legacy_map_row=(select to_jsonb(m) from public.event_maps m where m.id=v_legacy_map)
    and exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event)
      where draft_id=v_activity and published_draft_revision=3 and draft->'file'=v_other_file),'library overwrite isolated from other activities');

  begin
    perform public.save_activity_map_to_team_library(v_team,v_event,'event_map',v_map,null,'create_new',
      null,0,'Missing source version',gen_random_uuid());
    raise exception 'Saved an unpinned published map.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_activity_map_to_team_library(v_team,v_event,'activity_draft',v_activity,3,'create_new',
      null,0,'Unexpected source version',gen_random_uuid(),null,null,v_version);
    raise exception 'Accepted a publication version for a draft.';
  exception when invalid_parameter_value then null; end;
  -- v_version is the real version observed before the last replacement of v_map.
  begin
    perform public.save_activity_map_to_team_library(v_team,v_event,'event_map',v_map,null,'create_new',
      null,0,'From publication',gen_random_uuid(),null,null,v_version);
    raise exception 'Saved a stale published version.';
  exception when serialization_failure then
    perform pg_temp.map_check(sqlerrm='The published activity map changed before saving.','stale published version conflict');
  end;
  select template_version_id into strict v_version from public.event_maps where id=v_map;
  v_result:=public.save_activity_map_to_team_library(v_team,v_event,'event_map',v_map,null,'create_new',
    null,0,'From publication',gen_random_uuid(),null,null,v_version);
  perform pg_temp.map_check(v_result @> jsonb_build_object('event_id',null,'revision',1,'image_path',v_path)
    and v_result->'file'=jsonb_set(v_other_file,'{name}','"From publication"'),'reverse save from published version and shared draft image');
  v_result:=public.save_activity_map_to_team_library(v_team,v_early_event,'event_map',v_early_map,null,'create_new',
    null,0,'Early publication',gen_random_uuid(),v_bridge_hash,v_team_path,
    (select template_version_id from public.event_maps where id=v_early_map));
  perform pg_temp.map_check(v_result->'file'=jsonb_set(v_file,'{name}','"Early publication"') and v_result->>'image_path'=v_team_path,
    'reverse save from an external legacy event image');
  reset role;
  -- Exercise legacy upload priority, and replacement from the library when a publication
  -- predates the editable draft. Existing draft versions and requests remain immutable.
  select template_version_id into strict v_version from public.event_maps where id=v_map;
  v_replace_op:=gen_random_uuid();
  insert into storage.objects(bucket_id,name,owner_id,metadata) values
    ('stallrun-event-maps',v_team||'/'||v_event||'/'||v_replace_op,v_owner::text,'{"size":20971520,"mimetype":"image/png"}');
  set local role authenticated;
  perform public.replace_event_map(v_team,v_event,v_map,v_version,v_activity,2,v_replace_op);
  perform pg_temp.map_check(exists(select 1 from public.event_maps where id=v_map
    and template_snapshot#>>'{background,path}'=v_team||'/'||v_event||'/'||v_replace_op
    and not (template_snapshot->'background' ? 'bucket'))
    and exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event)
      where draft_revision=3 and published_draft_revision=2),'legacy upload priority and publication of older revision');

  reset role;
  update private.event_map_halls set draft_id=null,published_draft_revision=null,published_version_id=null,
    applied_template_id=v_template,applied_template_revision=1,applied_template_at=now()
    where (team_id,event_id,hall_id)=(v_team,v_event,v_hall) and event_day=v_day;
  set local role authenticated;
  v_result:=public.ensure_activity_map_template(v_team,v_event,v_hall,v_day,gen_random_uuid());
  perform pg_temp.map_check(v_result->'draft'->'file'=v_edit and v_result->'draft'->>'image_path'=v_path
    and v_result @> '{"draft_revision":1,"published_draft_revision":1,"source_template_id":null}',
    'detach prefers latest replacement provenance over original applied template');

  reset role;
  delete from private.event_map_halls where (team_id,event_id,hall_id)=(v_team,v_early_event,v_hall);
  select template_version_id into strict v_version from public.event_maps where id=v_early_map;
  set local role authenticated;
  begin
    perform public.preview_event_map_replacement(v_team,v_early_event,v_early_map,v_activity,2);
    raise exception 'Preview accepted another activity draft.';
  exception when foreign_key_violation then null; end;
  v_result:=public.replace_event_map(v_team,v_early_event,v_early_map,v_version,v_team_source,2,gen_random_uuid());
  perform pg_temp.map_check((v_result->>'draft_id')::uuid not in (v_team_source,v_early_draft)
    and exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_early_event)
      where draft_id=(v_result->>'draft_id')::uuid and draft_revision=1 and published_draft_revision=1 and source_template_id is null),
    'replacement created a missing configuration and independent draft');

  -- Publish an editable, legacy-derived activity draft directly in its own hall.
  v_stray_draft:=gen_random_uuid();
  perform public.save_map_draft(v_team,v_event,v_stray_draft,0,jsonb_set(v_file-'background','{name}','"West activity"'),
    v_location||jsonb_build_object('hallId',v_other_hall,'hallName','West'),null,gen_random_uuid());
  reset role;
  update private.map_drafts set source_template_id=v_wrong_target,source_template_revision=1,source_applied_at=now()
    where (team_id,id)=(v_team,v_stray_draft);
  set local role authenticated;
  select to_jsonb(c) into strict v_row from public.list_event_map_configuration_for_days(v_team,v_event) c where c.draft_id=v_stray_draft;
  v_result:=public.apply_activity_map_for_day(v_team,v_event,v_other_hall,v_stray_draft,1,
    (v_row->>'configuration_revision')::integer,gen_random_uuid(),v_day);
  perform pg_temp.map_check(v_result @> jsonb_build_object('draft_id',v_stray_draft,'draft_revision',1,
    'published_draft_revision',1,'source_template_id',null,'source_template_revision',null,'source_applied_at',null)
    and v_result#>'{draft,source_template_id}'='null'::jsonb,'direct publication detached the existing draft');
  v_west_map:=(v_result->>'published_map_id')::uuid;
  select template_version_id into strict v_version from public.event_maps where id=v_west_map;
  begin
    perform public.save_activity_map_to_team_library(v_team,v_event,'event_map',v_west_map,
      null,'create_new',null,0,'Unexpected background',gen_random_uuid(),v_hash,v_path,v_version);
    raise exception 'Attached an image to a publication without a background.';
  exception when invalid_parameter_value then null; end;
  v_apply_op:=gen_random_uuid();
  v_result:=public.apply_activity_map_for_day(v_team,v_event,v_hall,v_team_source,1,0,v_apply_op,v_day+1);
  perform pg_temp.map_check(v_result @> jsonb_build_object('draft',null,'draft_id',null,'published_draft_revision',null,
    'source_template_id',v_team_source,'source_template_revision',1) and v_result->>'source_applied_at' is not null,
    'legacy apply returns the selected team template and a null draft');
  perform pg_temp.map_check(public.apply_activity_map_copy_for_day(v_team,v_event,v_hall,v_team_source,1,0,v_apply_op,v_day+1)=v_result,
    'copy retry replays an apply_activity_map_for_day fallback without detaching the team template');
  begin
    perform public.preview_event_map_replacement(v_team,v_event,(v_result->>'published_map_id')::uuid,v_activity,2);
    raise exception 'Preview accepted a draft from another day of the same activity.';
  exception when foreign_key_violation then null; end;

  perform public.save_map_draft(v_team,v_event,v_stray_draft,1,v_edit-'background',
    v_location||jsonb_build_object('hallId',v_other_hall,'hallName','West'),null,gen_random_uuid());
  reset role;
  perform pg_temp.map_check(exists(select 1 from private.event_map_halls where draft_id=v_stray_draft and published_version_id=v_version),
    'direct apply stored the live version');
  update private.event_map_halls set published_draft_revision=null,published_version_id=null where draft_id=v_stray_draft;
  set local role authenticated;
  -- This separate publication has only a pre-migration receipt, with the original payload and response shape.
  perform public.save_map_draft(v_team,v_legacy_event,v_receipt_draft,0,v_file-'background',
    v_location||jsonb_build_object('hallId',v_other_hall,'hallName','West'),null,gen_random_uuid());
  reset role;
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_legacy_event,v_lead,'lead');
  select revision into strict v_expected_revision from private.event_map_halls where draft_id=v_receipt_draft;
  v_receipt_map:=pg_temp.legacy_publication(v_team,v_legacy_event,v_other_hall,v_file-'background','{}');
  update private.event_map_halls set revision=revision+1 where draft_id=v_receipt_draft;
  select (private.event_map_configuration_row(c)-'published_draft_revision')||
    jsonb_build_object('draft_id',null,'draft_revision',null,'draft_name',null,'draft',null,'booth_count',2,'map_revision','1')
    into strict v_legacy_result from private.event_map_halls c where c.draft_id=v_receipt_draft;
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(v_team,v_legacy_apply_op,v_owner,'apply_activity_map',v_legacy_event,
      jsonb_build_object('eventId',v_legacy_event,'hallId',v_other_hall,'sourceId',v_receipt_draft,'sourceRevision',1,
        'expectedConfigurationRevision',v_expected_revision,'eventDay',null),v_legacy_result);
  set local role authenticated;
  perform public.save_map_draft(v_team,v_legacy_event,v_receipt_draft,1,v_edit-'background',
    v_location||jsonb_build_object('hallId',v_other_hall,'hallName','West'),null,gen_random_uuid());
  perform pg_temp.map_check(public.apply_activity_map_copy_for_day(v_team,v_legacy_event,v_other_hall,v_receipt_draft,1,
    v_expected_revision,v_legacy_apply_op,null)=v_legacy_result,'copy retry returned the exact pre-migration response');
  begin
    perform public.apply_activity_map_copy_for_day(v_team,v_legacy_event,v_other_hall,v_receipt_draft,2,v_expected_revision,v_legacy_apply_op,null);
    raise exception 'Replayed a historical receipt with a different payload.';
  exception when invalid_parameter_value then null; end;
  perform pg_temp.map_actor(v_lead);
  begin
    perform public.apply_activity_map_copy_for_day(v_team,v_legacy_event,v_other_hall,v_receipt_draft,1,v_expected_revision,v_legacy_apply_op,null);
    raise exception 'Replayed another actor''s historical receipt.';
  exception when invalid_parameter_value then null; end;
  perform pg_temp.map_actor(v_owner);
  perform pg_temp.map_check((select count(*)=1 and bool_and(m.id=v_receipt_map and tv.version=1)
    from public.event_maps m join public.template_versions tv on tv.id=m.template_version_id
    where (m.team_id,m.event_id,m.hall_id)=(v_team,v_legacy_event,v_other_hall) and m.event_day is null),
    'cross-rollout retry preserved the single original publication');
  v_result:=public.ensure_activity_map_template(v_team,v_legacy_event,v_other_hall,null,gen_random_uuid());
  perform pg_temp.map_check(v_result @> jsonb_build_object('draft_id',v_receipt_draft,'draft_revision',2,'published_draft_revision',1),
    'historical apply_activity_map receipt proves revision 1 after an edit to revision 2');
  v_result:=public.ensure_activity_map_template(v_team,v_event,v_other_hall,v_day,gen_random_uuid());
  perform pg_temp.map_check(v_result @> jsonb_build_object('draft_id',v_stray_draft,'draft_revision',2,'published_draft_revision',1),
    'the original apply receipt proves revision 1 after an unpublished edit');

  -- Legacy replace changed the live version and recorded team template B, leaving the hall pointing to A.
  reset role;
  perform pg_temp.map_check(exists(select 1 from private.event_map_halls where draft_id=v_stray_draft
    and published_version_id=v_version and published_draft_revision=1),'ensure persisted the proven publication');
  select to_jsonb(d) into strict v_draft_before from private.map_drafts d where d.id=v_stray_draft;
  select jsonb_agg(to_jsonb(v) order by v.revision) into v_history_before from private.map_draft_versions v
    where v.draft_id=v_stray_draft;
  select pg_temp.published_version(v_team,tv.template_id,2,v_file-'background','{}') into strict v_version
    from public.template_versions tv where tv.id=v_version;
  insert into private.event_map_replacements(team_id,event_id,map_id,previous_version_id,replacement_version_id,
    source_template_id,source_template_revision,previous_map,previous_booths,replaced_by)
    select v_team,v_event,m.id,m.template_version_id,v_version,v_wrong_target,1,to_jsonb(m),
      (select jsonb_agg(to_jsonb(b) order by b.id) from public.event_booths b where b.event_map_id=m.id),v_owner
    from public.event_maps m where m.id=v_west_map;
  perform set_config('stallrun.map_replacement',v_version::text,true);
  update public.event_maps set template_version_id=v_version,name=v_file->>'name' where id=v_west_map;
  perform set_config('stallrun.map_replacement','',true);
  set local role authenticated;
  v_result:=public.ensure_activity_map_template(v_team,v_event,v_other_hall,v_day,gen_random_uuid());
  perform pg_temp.map_check((v_result->>'draft_id')::uuid not in (v_stray_draft,v_wrong_target)
    and v_result @> jsonb_build_object('published_map_id',v_west_map,'draft_revision',1,'published_draft_revision',1,
      'source_template_id',null,'draft',jsonb_build_object('event_id',v_event,'file',v_file-'background')),
    'materialized the live team replacement as a new independent activity draft');
  v_recovered_draft:=(v_result->>'draft_id')::uuid;
  reset role;
  perform pg_temp.map_check(exists(select 1 from private.event_map_halls where hall_id=v_other_hall and event_id=v_event
    and event_day=v_day and draft_id=v_recovered_draft and published_draft_revision=1 and published_version_id=v_version
    and applied_template_id is null and applied_template_revision is null and applied_template_at is null)
    and v_draft_before=(select to_jsonb(d) from private.map_drafts d where d.id=v_stray_draft)
    and v_history_before=(select jsonb_agg(to_jsonb(v) order by v.revision) from private.map_draft_versions v
      where v.draft_id=v_stray_draft),'repointed the hall and preserved every version of the displaced draft');
  select count(*) into v_draft_count from private.map_drafts where team_id=v_team and event_id=v_event;
  set local role authenticated;
  perform public.save_map_draft(v_team,v_event,v_recovered_draft,1,v_edit-'background',
    v_location||jsonb_build_object('hallId',v_other_hall,'hallName','West'),null,gen_random_uuid());
  v_result:=public.ensure_activity_map_template(v_team,v_event,v_other_hall,v_day,gen_random_uuid());
  perform pg_temp.map_check(v_result @> jsonb_build_object('draft_id',v_recovered_draft,'draft_revision',2,'published_draft_revision',1)
    and v_result#>'{draft,file}'=(v_edit-'background'),'fresh ensure retained the unpublished edit on the recovered draft');
  reset role;
  perform pg_temp.map_check((select count(*)=v_draft_count from private.map_drafts where team_id=v_team and event_id=v_event),
    'fresh ensure created no additional activity draft');
  set local role authenticated;
  perform public.replace_event_map(v_team,v_event,v_west_map,v_version,v_wrong_target,1,gen_random_uuid());
  reset role;
  perform pg_temp.map_check(exists(select 1 from private.event_map_halls c join public.event_maps m
    on (c.team_id,c.event_id,c.hall_id,c.event_day)=(m.team_id,m.event_id,m.hall_id,m.event_day)
    where m.id=v_west_map and m.template_version_id<>v_version and c.published_version_id=m.template_version_id
      and c.draft_id=v_recovered_draft and c.published_draft_revision=3),'subsequent replacement advanced the hall to the new live version');
end;
$$;

select 'Map library decouple: legacy and copy apply, live replacement recovery, publication evidence, version-pinned reverse save, S3 20MiB/128MP media and RPC grants passed.' as verification;
rollback;
