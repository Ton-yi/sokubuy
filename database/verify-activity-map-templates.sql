-- Verify activity-scoped template pins and exact image access. All fixtures roll back.
begin;
do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_manager uuid:=gen_random_uuid();
  v_runner uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_other_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_day_one date:=date '2030-05-03';
  v_day_two date:=date '2030-05-06';
  v_first_hash text:=repeat('a',64);
  v_second_hash text:=repeat('b',64);
  v_first_path text:=v_team||'/'||v_team||'/template/'||v_first_hash;
  v_second_path text:=v_team||'/'||v_team||'/template/'||v_second_hash;
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_first_file jsonb:='{"format":"stallrun.map-template.v1","name":"First revision","numbering":{"format":"hyphenated","numberWidth":2},"background":{"name":"hall.png","width":640,"height":480,"opacity":0.5},"cells":[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]}';
  v_second_file jsonb:=jsonb_set(v_first_file,'{name}','"Second revision"');
  v_pin jsonb;
  v_configuration jsonb;
begin
  if has_function_privilege('anon','public.list_event_map_templates(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.add_event_map_template(uuid,uuid,uuid,integer)','EXECUTE')
    or has_table_privilege('authenticated','private.activity_map_templates','SELECT')
    or has_table_privilege('authenticated','private.activity_map_templates','INSERT') then
    raise exception 'Activity template grants exceed the intended RPC surface.';
  end if;

  insert into auth.users(id) values(v_owner),(v_manager),(v_runner);
  insert into public.teams(id,name,created_by) values(v_team,'Activity map template fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values
    (v_team,v_owner,'owner','member','Owner'),(v_team,v_manager,'member','event_guest','Activity manager'),
    (v_team,v_runner,'member','member','Runner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Two days'),(v_other_event,v_team,'Different event');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_manager,'lead');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East');

  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  set local role authenticated;
  insert into storage.objects(bucket_id,name,owner_id,metadata) values
    ('stallrun-map-drafts',v_first_path,v_owner::text,'{"size":100,"mimetype":"image/png"}'),
    ('stallrun-map-drafts',v_second_path,v_owner::text,'{"size":100,"mimetype":"image/png"}');
  perform public.save_map_draft(v_team,null,v_template,0,v_first_file,v_location,v_first_hash,gen_random_uuid(),v_first_path);
  perform public.save_map_draft(v_team,null,v_template,1,v_second_file,v_location,v_second_hash,gen_random_uuid(),v_second_path);
  perform public.set_event_days(v_team,v_event,array[v_day_one,v_day_two],0);
  reset role;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_manager,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',v_manager::text,true);
  set local role authenticated;
  if public.list_event_map_templates(v_team,v_event) is distinct from '[]'::jsonb
    or exists(select 1 from storage.objects where bucket_id='stallrun-map-drafts' and name in (v_first_path,v_second_path)) then
    raise exception 'Unpinned team assets were already available to a scoped activity manager.';
  end if;
  v_pin:=public.add_event_map_template(v_team,v_event,v_template,1);
  if v_pin->'file' is distinct from v_first_file
    or public.add_event_map_template(v_team,v_event,v_template,1) is distinct from v_pin then
    raise exception 'The activity did not pin or safely retry the requested revision.';
  end if;
  if public.list_event_map_templates(v_team,v_event) is distinct from jsonb_build_array(v_pin)
    or not exists(select 1 from storage.objects where bucket_id='stallrun-map-drafts' and name=v_first_path)
    or exists(select 1 from storage.objects where bucket_id='stallrun-map-drafts' and name=v_second_path) then
    raise exception 'The activity template list or preview image leaked outside the pinned version.';
  end if;
  begin
    perform public.list_event_map_templates(v_team,v_other_event);
    raise exception 'Scoped manager could list another activity''s templates.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.add_event_map_template(v_team,v_other_event,v_template,1);
    raise exception 'Scoped manager could pin a template in another activity.';
  exception when insufficient_privilege then null; end;
  v_configuration:=public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_day_one);
  perform public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,
    (v_configuration->>'configuration_revision')::integer,gen_random_uuid(),v_day_one);
  v_configuration:=public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_day_two);
  perform public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,2,
    (v_configuration->>'configuration_revision')::integer,gen_random_uuid(),v_day_two);
  if (select array_agg((p->>'revision')::integer order by (p->>'revision')::integer)
      from jsonb_array_elements(public.list_event_map_templates(v_team,v_event)) p) is distinct from array[1,2]
    or (select count(distinct draft_id) from public.list_event_map_configuration_for_days(v_team,v_event))<>2 then
    raise exception 'The existing day apply path did not pin its revision or lost independent day maps.';
  end if;
  reset role;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  set local role authenticated;
  perform public.save_map_draft(v_team,null,v_template,2,jsonb_set(v_second_file,'{name}','"New source revision"'),
    v_location,v_second_hash,gen_random_uuid(),v_second_path);
  if (select array_agg((p->>'revision')::integer order by (p->>'revision')::integer)
      from jsonb_array_elements(public.list_event_map_templates(v_team,v_event)) p) is distinct from array[1,2]
    or public.list_event_map_templates(v_team,v_other_event) is distinct from '[]'::jsonb then
    raise exception 'Saving a source revision advanced existing pins or changed another activity.';
  end if;
  reset role;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  set local role authenticated;
  begin
    perform public.list_event_map_templates(v_team,v_event);
    raise exception 'A runner could read the activity template management list.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.add_event_map_template(v_team,v_event,v_template,3);
    raise exception 'A runner pinned a template.';
  exception when insufficient_privilege then null; end;
  reset role;
end;
$$;
rollback;
select 'Activity map templates: scoped pins, immutable revisions, exact image access, and independent day reuse passed.' as verification;
