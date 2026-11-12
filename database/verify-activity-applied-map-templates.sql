-- Verify the effective references with rollback-only fixtures.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.applied_template_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_member uuid:=gen_random_uuid();
  v_outsider uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_other_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_first uuid:=gen_random_uuid();
  v_replacement uuid:=gen_random_uuid();
  v_draft uuid;
  v_day2_draft uuid;
  v_map uuid;
  v_version uuid;
  v_day date:='2099-06-09';
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Layout A","numbering":{"format":"hyphenated","numberWidth":2},"cells":[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]}';
  v_replacement_file jsonb:=jsonb_set(v_file,'{name}','"Layout B"');
begin
  if has_function_privilege('anon','public.list_applied_activity_map_templates(uuid,uuid)','EXECUTE') then
    raise exception 'Anonymous sessions can call the activity template picker.';
  end if;
  insert into auth.users(id) values(v_owner),(v_member),(v_outsider);
  insert into public.teams(id,name,created_by) values(v_team,'Applied template fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values(v_team,v_owner,'owner','Owner'),(v_team,v_member,'member','Member');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Applied templates'),(v_other_event,v_team,'Other activity');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East');

  set local role authenticated;
  perform pg_temp.applied_template_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day+1],0);
  perform public.save_map_draft(v_team,null,v_first,0,v_file,v_location,null,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_replacement,0,v_replacement_file,v_location,null,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_replacement,1,jsonb_set(v_replacement_file,'{name}','"Layout B, later revision"'),v_location,null,gen_random_uuid());
  perform public.add_event_map_template(v_team,v_event,v_replacement,1);
  if exists(select 1 from public.list_applied_activity_map_templates(v_team,v_event)) then
    raise exception 'An unused pinned revision was shown as applied.';
  end if;
  v_draft:=(public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_first,1,0,gen_random_uuid(),v_day)->>'draft_id')::uuid;
  v_day2_draft:=(public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_first,1,0,gen_random_uuid(),v_day+1)->>'draft_id')::uuid;
  v_map:=(public.publish_event_map_for_day(v_team,v_event,public.reserve_map_draft_publication(v_team,v_event,v_day2_draft,1),
    v_venue,v_hall,'East','Published map',v_file->'cells',v_file->'numbering',v_day+1)->>'id')::uuid;
  if not exists(select 1 from public.list_applied_activity_map_templates(v_team,v_event)
      where event_day=v_day+1 and published and template->>'id'=v_first::text) then
    raise exception 'The initial publication lost its applied source.';
  end if;
  select template_version_id into strict v_version from public.event_maps where id=v_map;
  perform public.replace_event_map(v_team,v_event,v_map,v_version,v_replacement,1,gen_random_uuid());

  perform pg_temp.applied_template_actor(v_member);
  if (select count(*) from public.list_applied_activity_map_templates(v_team,v_event))<>2
    or not exists(select 1 from public.list_applied_activity_map_templates(v_team,v_event)
      where event_day=v_day and not published and template->>'id'=v_first::text)
    or not exists(select 1 from public.list_applied_activity_map_templates(v_team,v_event)
      where event_day=v_day+1 and published and template->>'id'=v_replacement::text
        and template->>'revision'='1' and template->'file'->>'name'='Layout B')
    or exists(select 1 from public.list_applied_activity_map_templates(v_team,v_other_event)) then
    raise exception 'Applied template day, exact revision, or event isolation is incorrect.';
  end if;

  perform pg_temp.applied_template_actor(v_outsider);
  begin
    perform public.list_applied_activity_map_templates(v_team,v_event);
    raise exception 'An outsider read an activity template.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.applied_template_actor(v_owner);
  perform public.cancel_event_map_template_for_day(v_team,v_event,v_hall,v_draft,2,gen_random_uuid(),v_day);
  perform public.delete_team_map_asset(v_team,'template',v_replacement,2,gen_random_uuid());
  if (select count(*) from public.list_applied_activity_map_templates(v_team,v_event))<>1
    or not exists(select 1 from public.list_applied_activity_map_templates(v_team,v_event)
      where event_day=v_day+1 and published and template->>'id'=v_replacement::text and template->>'revision'='1') then
    raise exception 'Cancellation left a stale reference or catalogue archival removed a published reference.';
  end if;
end $$;

select 'Applied activity templates: effective day, exact replacement source, catalogue archival, and activity access passed.' as verification;
rollback;
