-- Exercise the library removal boundary without persisting fixtures.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.hall_background_removal_actor(p_actor uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end;
$$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_member uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_other_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_other_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_operation uuid:=gen_random_uuid();
  v_day date:='2099-08-03';
  v_hash text:=repeat('a',64);
  v_other_hash text:=repeat('b',64);
  v_path text:=v_owner||'/'||v_team||'/template/'||v_hash;
  v_other_path text:=v_team||'/'||v_team||'/template/'||v_other_hash;
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Venue','hallId',v_hall,'hallName','Hall');
  v_other_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Venue','hallId',v_other_hall,'hallName','Other hall');
  v_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Background removal fixture","numbering":{"format":"hyphenated","numberWidth":2},"cells":[],"background":{"name":"Fixture.png","width":800,"height":600,"opacity":1}}';
  v_receipt jsonb;
  v_copy uuid;
begin
  if has_function_privilege('anon','public.delete_hall_map_background(uuid,uuid,text,uuid)','EXECUTE')
    or has_table_privilege('authenticated','private.hall_map_background_removals','SELECT') then
    raise exception 'A client can bypass the hall background removal command.';
  end if;
  insert into auth.users(id) values (v_owner),(v_member);
  insert into public.teams(id,name,created_by) values (v_team,'Background removal fixture',v_owner),(v_other_team,'Other team',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values (v_team,v_owner,'owner','Owner'),(v_team,v_member,'member','Member');
  insert into public.events(id,team_id,name) values (v_event,v_team,'Background removal fixture');
  insert into public.venues(id,team_id,name) values (v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values (v_hall,v_team,v_venue,'Hall'),(v_other_hall,v_team,v_venue,'Other hall');
  insert into storage.objects(bucket_id,name,owner_id,metadata) values
    ('stallrun-map-drafts',v_path,v_owner::text,'{"size":1234,"mimetype":"image/png"}'),
    ('stallrun-map-drafts',v_other_path,v_owner::text,'{"size":1234,"mimetype":"image/png"}');

  set local role authenticated;
  perform pg_temp.hall_background_removal_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day],0);
  perform public.save_map_draft(v_team,null,v_template,0,v_file,v_location,v_hash,gen_random_uuid(),v_path);
  perform public.save_map_draft(v_team,null,gen_random_uuid(),0,v_file,v_location,v_other_hash,gen_random_uuid(),v_other_path);
  perform public.save_map_draft(v_team,null,gen_random_uuid(),0,v_file,v_other_location,v_hash,gen_random_uuid(),v_path);
  v_copy:=(public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day)->>'draft_id')::uuid;

  perform pg_temp.hall_background_removal_actor(v_member);
  begin
    perform public.delete_hall_map_background(v_team,v_hall,v_hash,gen_random_uuid());
    raise exception 'A regular member deleted a library background.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.hall_background_removal_actor(v_owner);
  begin
    perform public.delete_hall_map_background(v_other_team,v_hall,v_hash,gen_random_uuid());
    raise exception 'A background was deleted across teams.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.delete_hall_map_background(v_team,v_other_hall,v_other_hash,gen_random_uuid());
    raise exception 'An unlisted image was blocked preemptively.';
  exception when foreign_key_violation then null; end;

  v_receipt:=public.delete_hall_map_background(v_team,v_hall,v_hash,v_operation);
  if v_receipt is distinct from jsonb_build_object('teamId',v_team,'hallId',v_hall,'imageHash',v_hash,'removed',true)
    or public.delete_hall_map_background(v_team,v_hall,v_hash,v_operation) is distinct from v_receipt
    or public.delete_hall_map_background(v_team,v_hall,v_hash,gen_random_uuid()) is distinct from v_receipt then
    raise exception 'Hall background removal was not idempotent.';
  end if;
  begin
    perform public.delete_hall_map_background(v_team,v_hall,v_other_hash,v_operation);
    raise exception 'A removal operation ID was reused for another image.';
  exception when invalid_parameter_value then null; end;

  perform public.save_map_draft(v_team,null,v_template,1,v_file,v_location,v_hash,gen_random_uuid(),v_path);
  if (select array_agg(image_hash) from public.list_hall_map_backgrounds(v_team,v_hall)) is distinct from array[v_other_hash]
    or (select array_agg(image_hash) from public.list_hall_map_backgrounds(v_team,v_other_hall)) is distinct from array[v_hash]
    or (select count(*) from public.list_map_draft_versions(v_team,null,v_template) where image_path=v_path)<>2
    or not exists(select 1 from public.list_map_drafts(v_team,v_event) where id=v_copy and image_path=v_path)
    or not exists(select 1 from storage.objects where bucket_id='stallrun-map-drafts' and name=v_path) then
    raise exception 'Removal revived on a template save or broke another hall, image, or map revision.';
  end if;
end;
$$;

select 'Hall background removal: catalogue permissions, replay, durable hall isolation and existing image references passed.' as verification;
rollback;
