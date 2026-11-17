-- Apply and replace map revisions with default zoom rules. All fixtures roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid(); v_template uuid:=gen_random_uuid();
  v_day date:=date '2099-07-02';
  v_replace_operation uuid:=gen_random_uuid();
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Zoom rules","numbering":{"format":"hyphenated","numberWidth":2},
    "cells":[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]}';
  v_height constant jsonb:='{"mode":"height","percent":100}';
  v_percent constant jsonb:='{"mode":"percent","percent":175}';
  v_invalid jsonb;
  v_saved jsonb;
  v_map uuid; v_other_map uuid; v_old_version uuid;
  v_old_snapshot jsonb;
  v_result jsonb;
begin
  insert into auth.users(id) values(v_owner);
  insert into public.teams(id,name,created_by) values(v_team,'Map zoom fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values(v_team,v_owner,'owner','member','Owner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Two-day map zoom fixture');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day+1],0);
  perform public.save_map_draft(v_team,null,v_template,0,v_file,v_location,null,gen_random_uuid());
  for v_invalid in select value from jsonb_array_elements('[null,[],{"mode":"height"},{"mode":"bad","percent":100},
      {"mode":"width","percent":"100"},{"mode":"percent","percent":401},{"mode":"percent","percent":24},
      {"mode":"percent","percent":150.5},{"mode":"height","percent":100,"extra":true}]') loop
    begin
      perform public.save_map_draft(v_team,null,v_template,1,v_file||jsonb_build_object('zoomRule',v_invalid),v_location,null,gen_random_uuid());
      raise exception 'The template accepted an invalid zoom rule: %',v_invalid;
    exception when invalid_parameter_value then null; end;
  end loop;
  v_saved:=public.save_map_draft(v_team,null,v_template,1,v_file||jsonb_build_object('zoomRule',v_height),v_location,null,gen_random_uuid());
  if v_saved #> '{file,zoomRule}' is distinct from v_height or v_saved->>'revision' is distinct from '2' then
    raise exception 'The saved template revision lost its default zoom rule.';
  end if;
  perform public.save_map_draft(v_team,null,v_template,2,v_file||jsonb_build_object('zoomRule',v_percent),v_location,null,gen_random_uuid());

  v_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day)->>'published_map_id')::uuid;
  v_other_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,2,0,gen_random_uuid(),v_day+1)->>'published_map_id')::uuid;
  select template_version_id,template_snapshot into strict v_old_version,v_old_snapshot from public.event_maps where id=v_map;
  if v_old_snapshot ? 'zoomRule' or not exists(select 1 from public.event_maps where id=v_other_map
      and template_snapshot->'zoomRule'=v_height and template_snapshot->'background'='{}'::jsonb
      and template_content_hash=encode(sha256(convert_to(template_snapshot::text,'UTF8')),'hex')) then
    raise exception 'Applied maps did not retain their exact template revisions and content hashes.';
  end if;

  perform public.add_event_map_template(v_team,v_event,v_template,3);
  v_result:=public.replace_event_map(v_team,v_event,v_map,v_old_version,v_template,3,v_replace_operation);
  if v_result->>'id' is distinct from v_map::text
    or public.replace_event_map(v_team,v_event,v_map,v_old_version,v_template,3,v_replace_operation) is distinct from v_result
    or not exists(select 1 from public.event_maps where id=v_map and template_snapshot->'zoomRule'=v_percent
      and template_content_hash=encode(sha256(convert_to(template_snapshot::text,'UTF8')),'hex'))
    or not exists(select 1 from public.event_maps where id=v_other_map and template_snapshot->'zoomRule'=v_height) then
    raise exception 'Replacing the map did not freeze its updated zoom rule for just the selected day.';
  end if;
  reset role;
  if not exists(select 1 from private.event_map_replacements where map_id=v_map and previous_map->'template_snapshot'=v_old_snapshot)
    or not exists(select 1 from public.template_versions where id=v_old_version and zoom_rule is null) then
    raise exception 'Replacement changed a historical map version or snapshot.';
  end if;
end;
$$;

select 'Map default zoom: validated template revisions, day-specific snapshots, hashes, replacement and legacy compatibility passed.' as verification;
rollback;
