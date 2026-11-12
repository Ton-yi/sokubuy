-- Verify private image reuse and hall isolation without persisting fixtures.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.hall_background_actor(p_actor uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end;
$$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_member uuid:=gen_random_uuid();
  v_guest uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_foreign_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_other_hall uuid:=gen_random_uuid();
  v_original uuid:=gen_random_uuid();
  v_hash_old text:=repeat('a',64);
  v_hash_current text:=repeat('b',64);
  v_hash_activity text:=repeat('c',64);
  v_path_old text:=v_owner||'/'||v_team||'/template/'||v_hash_old;
  v_path_current text:=v_team||'/'||v_team||'/template/'||v_hash_current;
  v_path_activity text:=v_team||'/'||v_team||'/'||v_event||'/'||v_hash_activity;
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Venue','hallId',v_hall,'hallName','Hall');
  v_location_other jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Venue','hallId',v_other_hall,'hallName','Other hall');
  v_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Background fixture","numbering":{"format":"hyphenated","numberWidth":2},"cells":[],"background":{"name":"Fixture.png","width":800,"height":600,"opacity":1}}';
  v_seed record;
  v_copy jsonb;
begin
  if has_function_privilege('anon','public.list_hall_map_backgrounds(uuid,uuid)','EXECUTE')
    or not exists (select 1 from storage.buckets where id='stallrun-map-drafts' and not public) then
    raise exception 'Hall backgrounds are publicly exposed.';
  end if;
  insert into auth.users(id) values (v_owner),(v_member),(v_guest);
  insert into public.teams(id,name,created_by) values (v_team,'Hall background fixtures',v_owner),(v_foreign_team,'Other team',v_owner);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values
    (v_team,v_owner,'owner','member','Owner'),(v_team,v_member,'member','member','Member'),
    (v_team,v_guest,'member','event_guest','Guest');
  insert into public.events(id,team_id,name) values (v_event,v_team,'Hall background activity');
  insert into public.event_members(team_id,event_id,user_id,role) values (v_team,v_event,v_guest,'lead');
  insert into public.venues(id,team_id,name) values (v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values (v_hall,v_team,v_venue,'Hall'),(v_other_hall,v_team,v_venue,'Other hall');
  insert into storage.objects(bucket_id,name,owner_id,metadata) values
    ('stallrun-map-drafts',v_path_old,v_owner::text,'{"size":1234,"mimetype":"image/png"}'),
    ('stallrun-map-drafts',v_path_current,v_owner::text,'{"size":1234,"mimetype":"image/png"}'),
    ('stallrun-map-drafts',v_path_activity,v_owner::text,'{"size":1234,"mimetype":"image/png"}');

  set local role authenticated;
  perform pg_temp.hall_background_actor(v_owner);
  perform public.save_map_draft(v_team,null,v_original,0,v_file,v_location,v_hash_old,gen_random_uuid(),v_path_old);
  perform public.save_map_draft(v_team,null,v_original,1,v_file,v_location,v_hash_current,gen_random_uuid(),v_path_current);
  perform public.save_map_draft(v_team,null,gen_random_uuid(),0,v_file,v_location,v_hash_current,gen_random_uuid(),v_path_current);
  perform public.save_map_draft(v_team,null,gen_random_uuid(),0,v_file,v_location_other,v_hash_current,gen_random_uuid(),v_path_current);
  perform public.save_map_draft(v_team,v_event,gen_random_uuid(),0,v_file,v_location,v_hash_activity,gen_random_uuid(),v_path_activity);
  if (public.delete_team_map_asset(v_team,'template',v_original,2,gen_random_uuid())->>'removed') is distinct from 'true' then
    raise exception 'Could not archive the original template fixture.';
  end if;

  perform pg_temp.hall_background_actor(v_member);
  if (select count(*) from public.list_hall_map_backgrounds(v_team,v_hall))<>2
    or (select array_agg(image_hash) from public.list_hall_map_backgrounds(v_team,v_other_hall)) is distinct from array[v_hash_current]
    or not exists (select 1 from storage.objects where bucket_id='stallrun-map-drafts' and name=v_path_old) then
    raise exception 'Hall backgrounds lost historical images or mixed scopes or duplicates.';
  end if;
  select * into strict v_seed from public.list_hall_map_backgrounds(v_team,v_hall) where image_hash=v_hash_old;
  if v_seed.image_path is distinct from v_path_old or v_seed.background is distinct from v_file->'background' then
    raise exception 'The historic private image could not seed a template.';
  end if;

  perform pg_temp.hall_background_actor(v_guest);
  begin
    perform public.list_hall_map_backgrounds(v_team,v_hall);
    raise exception 'An activity guest accessed the hall library.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.hall_background_actor(v_owner);
  begin
    perform public.list_hall_map_backgrounds(v_foreign_team,v_hall);
    raise exception 'A hall library crossed the selected team.';
  exception when insufficient_privilege then null; end;
  v_copy:=public.save_map_draft(v_team,null,gen_random_uuid(),0,jsonb_set(v_file,'{background}',v_seed.background),v_location,
    v_seed.image_hash,gen_random_uuid(),v_seed.image_path);
  if v_copy->>'image_path' is distinct from v_path_old or (select count(*) from public.list_hall_map_backgrounds(v_team,v_hall))<>2 then
    raise exception 'Saving a new template failed to retain the image or created a duplicate library entry.';
  end if;
end;
$$;

select 'Hall map backgrounds: hall isolation, private access, archived history, deduplication and seed reuse passed.' as verification;
rollback;
