-- Roll back fixtures after testing activity-only template removal.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.template_removal_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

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
  v_first uuid:=gen_random_uuid();
  v_second uuid:=gen_random_uuid();
  v_draft1 uuid;
  v_draft2 uuid;
  v_draft3 uuid;
  v_new_draft uuid;
  v_map uuid;
  v_version uuid;
  v_first_published_version uuid;
  v_operation uuid:=gen_random_uuid();
  v_replace uuid:=gen_random_uuid();
  v_reserved uuid;
  v_result jsonb;
  v_replacement jsonb;
  v_expected1 jsonb;
  v_expected2 jsonb;
  v_expected_new jsonb;
  v_day date:='2099-05-11';
  v_hash text:=repeat('a',64);
  v_path text:=v_team||'/'||v_team||'/template/'||v_hash;
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Layout A","numbering":{"format":"hyphenated","numberWidth":2},"cells":[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]}';
  v_first_file jsonb:=v_file||'{"background":{"name":"hall.png","width":640,"height":480,"opacity":1}}';
  v_second_file jsonb:=jsonb_set(v_file,'{name}','"Layout B"');
begin
  if has_function_privilege('anon','public.remove_applied_activity_map_template(uuid,uuid,uuid,jsonb,uuid)','EXECUTE') then
    raise exception 'Anonymous sessions can remove applied templates.';
  end if;
  insert into auth.users(id) values(v_owner),(v_manager),(v_runner);
  insert into public.teams(id,name,created_by) values(v_team,'Template removal fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values
    (v_team,v_owner,'owner','member','Owner'),(v_team,v_manager,'member','event_guest','Activity manager'),(v_team,v_runner,'member','member','Runner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Template removal'),(v_other_event,v_team,'Other activity');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_manager,'lead');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East');

  set local role authenticated;
  perform pg_temp.template_removal_actor(v_owner);
  insert into storage.objects(bucket_id,name,owner_id,metadata) values
    ('stallrun-map-drafts',v_path,v_owner::text,'{"size":100,"mimetype":"image/png"}');
  perform public.set_event_days(v_team,v_event,array[v_day,v_day+1,v_day+2],0);
  perform public.save_map_draft(v_team,null,v_first,0,v_first_file,v_location,v_hash,gen_random_uuid(),v_path);
  perform public.save_map_draft(v_team,null,v_first,1,jsonb_set(v_first_file,'{name}','"Layout A revision 2"'),v_location,v_hash,gen_random_uuid(),v_path);
  perform public.save_map_draft(v_team,null,v_second,0,v_second_file,v_location,null,gen_random_uuid());
  perform public.apply_event_map_template_for_day(v_team,v_other_event,v_hall,v_first,1,0,gen_random_uuid(),null);

  perform pg_temp.template_removal_actor(v_manager);
  v_draft1:=(public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_first,1,0,gen_random_uuid(),v_day)->>'draft_id')::uuid;
  v_draft2:=(public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_first,2,0,gen_random_uuid(),v_day+1)->>'draft_id')::uuid;
  v_draft3:=(public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_second,1,0,gen_random_uuid(),v_day+2)->>'draft_id')::uuid;
  v_map:=(public.publish_event_map_for_day(v_team,v_event,public.reserve_map_draft_publication(v_team,v_event,v_draft3,1),
    v_venue,v_hall,'East','Published map',v_file->'cells',v_file->'numbering',v_day+2)->>'id')::uuid;
  v_reserved:=public.reserve_map_draft_publication(v_team,v_event,v_draft1,1);
  v_expected1:=jsonb_build_object('draftId',v_draft1,'hallId',v_hall,'eventDay',v_day,'configurationRevision',2);
  v_expected2:=jsonb_build_object('draftId',v_draft2,'hallId',v_hall,'eventDay',v_day+1,'configurationRevision',2);

  perform pg_temp.template_removal_actor(v_runner);
  begin
    perform public.remove_applied_activity_map_template(v_team,v_event,v_first,jsonb_build_array(v_expected1,v_expected2),v_operation);
    raise exception 'A runner removed an activity template.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.template_removal_actor(v_manager);
  begin
    perform public.remove_applied_activity_map_template(v_team,v_other_event,v_first,'[]'::jsonb,gen_random_uuid());
    raise exception 'A scoped activity manager removed a different activity template.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.remove_applied_activity_map_template(v_team,v_event,v_first,jsonb_build_array(v_expected1),v_operation);
    raise exception 'A stale client removed a template with an unseen draft.';
  exception when serialization_failure then null; end;
  if (select count(*) from public.list_applied_activity_map_templates(v_team,v_event))<>3 then
    raise exception 'A rejected removal partially changed the activity.';
  end if;

  v_result:=public.remove_applied_activity_map_template(v_team,v_event,v_first,jsonb_build_array(v_expected1,v_expected2),v_operation);
  if jsonb_array_length(v_result->'configurations')<>2 or v_result->>'templateId' is distinct from v_first::text
    or exists(select 1 from jsonb_array_elements(v_result->'configurations') c
      where c->>'draft_id' is not null or c->>'published_map_id' is not null or c->>'configuration_revision'<>'3')
    or public.remove_applied_activity_map_template(v_team,v_event,v_first,jsonb_build_array(v_expected2,v_expected1),v_operation) is distinct from v_result
    or (select count(*) from public.list_event_map_configuration_for_days(v_team,v_event))<>3
    or (select count(*) from public.list_applied_activity_map_templates(v_team,v_event))<>1
    or exists(select 1 from jsonb_array_elements(public.list_event_map_templates(v_team,v_event)) t where t->>'id'=v_first::text)
    or exists(select 1 from storage.objects where bucket_id='stallrun-map-drafts' and name=v_path) then
    raise exception 'Activity removal did not clear both dates, active pins, and unneeded scoped image access while retaining halls.';
  end if;
  begin
    perform public.preview_event_map_replacement(v_team,v_event,v_map,v_first,1);
    raise exception 'A deactivated pin could still preview a replacement.';
  exception when foreign_key_violation then null; end;
  begin
    perform public.publish_event_map_for_day(v_team,v_event,v_reserved,v_venue,v_hall,'East','Stale publication',v_file->'cells',v_file->'numbering',v_day);
    raise exception 'A reserved stale editor republished a removed activity map.';
  exception when serialization_failure then null; end;
  begin
    perform public.save_map_draft(v_team,v_event,v_draft2,1,v_file,v_location,null,gen_random_uuid());
    raise exception 'A stale editor saved a removed activity draft.';
  exception when serialization_failure then null; end;

  perform pg_temp.template_removal_actor(v_owner);
  if not exists(select 1 from public.list_map_drafts(v_team,null) where id=v_first and revision=2)
    or not exists(select 1 from public.list_applied_activity_map_templates(v_team,v_other_event) where template->>'id'=v_first::text) then
    raise exception 'Removing from the activity changed the team template or another activity.';
  end if;

  -- Explicit reuse reactivates a single revision, while replay cannot remove it again.
  perform pg_temp.template_removal_actor(v_manager);
  v_new_draft:=(public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_first,1,3,gen_random_uuid(),v_day)->>'draft_id')::uuid;
  if public.remove_applied_activity_map_template(v_team,v_event,v_first,jsonb_build_array(v_expected1,v_expected2),v_operation) is distinct from v_result
    or not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) where draft_id=v_new_draft) then
    raise exception 'An accepted removal replay touched the new application.';
  end if;
  select template_version_id into strict v_first_published_version from public.event_maps where id=v_map;
  perform pg_temp.template_removal_actor(v_owner);
  insert into storage.objects(bucket_id,name,owner_id,metadata) values
    ('stallrun-event-maps',v_team||'/'||v_event||'/'||v_replace,v_owner::text,'{"size":100,"mimetype":"image/png"}');
  v_replacement:=public.replace_event_map(v_team,v_event,v_map,v_first_published_version,v_first,1,v_replace);
  v_expected_new:=jsonb_build_array(jsonb_build_object('draftId',v_new_draft,'hallId',v_hall,'eventDay',v_day,'configurationRevision',4));
  begin
    perform public.remove_applied_activity_map_template(v_team,v_event,v_first,v_expected_new,gen_random_uuid());
    raise exception 'The activity removed a template still used by an actual published replacement.';
  exception when unique_violation then null; end;
  if not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) where draft_id=v_new_draft) then
    raise exception 'A rejected published-template removal cleared an unpublished draft.';
  end if;
  select template_version_id into strict v_version from public.event_maps where id=v_map;
  perform public.replace_event_map(v_team,v_event,v_map,v_version,v_second,1,gen_random_uuid());
  perform public.remove_applied_activity_map_template(v_team,v_event,v_first,v_expected_new,gen_random_uuid());
  if public.replace_event_map(v_team,v_event,v_map,v_first_published_version,v_first,1,v_replace) is distinct from v_replacement
    or not exists(select 1 from public.list_applied_activity_map_templates(v_team,v_event)
      where published and event_day=v_day+2 and template->>'id'=v_second::text) then
    raise exception 'Removing a historical source damaged an accepted replacement or current map.';
  end if;
end $$;

select 'Activity template removal: activity and date isolation, protected published maps, inactive pins, fresh reuse, and immutable receipts passed.' as verification;
rollback;
