-- Validates display settings through the same saved revisions and activities used by the editor.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid(); v_template uuid:=gen_random_uuid();
  v_copy uuid:=gen_random_uuid(); v_operation uuid:=gen_random_uuid();
  v_day date:=date '2099-07-02';
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_base constant jsonb:='{"format":"stallrun.map-template.v1","name":"Booth labels","numbering":{"format":"hyphenated","numberWidth":2},
    "zoomRule":{"mode":"height","percent":100},"cells":[
      {"id":"one","prefix":"A","number":7,"split":"double","splitDirection":"diagonal","splitReversed":true,
        "geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
      {"id":"two","prefix":"B","number":7,"split":"single","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}}],
    "groups":[{"id":"row","name":"Row","cellIds":["one","two"]}]}';
  v_style constant jsonb:='{"showPrefix":false,"fontScale":1.25,"mode":"auto","splitZoom":2.25}';
  v_next_style constant jsonb:='{"showPrefix":true,"fontScale":1.75,"mode":"split","splitZoom":2.5}';
  v_override constant jsonb:='{"fontScale":1.5}';
  v_next_override constant jsonb:='{"showPrefix":false,"mode":"merged"}';
  v_styled jsonb:=jsonb_set(v_base||jsonb_build_object('labelStyle',v_style),'{cells,0,labelStyle}',v_override);
  v_next jsonb:=jsonb_set(jsonb_set(v_styled,'{labelStyle}',v_next_style),'{cells,0,labelStyle}',v_next_override);
  v_invalid jsonb;
  v_legacy_map uuid; v_styled_map uuid; v_legacy_version uuid;
  v_legacy_snapshot jsonb; v_styled_snapshot jsonb; v_replaced_snapshot jsonb;
  v_booths jsonb; v_result jsonb;
begin
  if has_function_privilege('anon','private.valid_map_label_style(jsonb,boolean)','EXECUTE')
    or has_function_privilege('authenticated','private.valid_map_label_style(jsonb,boolean)','EXECUTE')
    or has_function_privilege('authenticated',
      'private.event_map_snapshot_json(integer,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)','EXECUTE') then
    raise exception 'Internal map label helpers were granted to a client role.';
  end if;
  insert into auth.users(id) values(v_owner);
  insert into public.teams(id,name,created_by) values(v_team,'Map labels fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values(v_team,v_owner,'owner','member','Owner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Two-day map labels fixture');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day+1],0);
  perform public.save_map_draft(v_team,null,v_template,0,v_base,v_location,null,gen_random_uuid());
  for v_invalid in select value from jsonb_array_elements('[null,[],{},
    {"showPrefix":true,"fontScale":1,"mode":"auto"},
    {"showPrefix":"true","fontScale":1,"mode":"auto","splitZoom":2},
    {"showPrefix":true,"fontScale":0.4,"mode":"auto","splitZoom":2},
    {"showPrefix":true,"fontScale":1,"mode":"bad","splitZoom":2},
    {"showPrefix":true,"fontScale":1,"mode":"auto","splitZoom":4.01},
    {"showPrefix":true,"fontScale":1,"mode":"auto","splitZoom":"2"}]') loop
    begin
      perform public.save_map_draft(v_team,null,v_template,1,v_base||jsonb_build_object('labelStyle',v_invalid),
        v_location,null,gen_random_uuid());
      raise exception 'The template accepted an invalid label style: %',v_invalid;
    exception when invalid_parameter_value then null; end;
  end loop;
  for v_invalid in select value from jsonb_array_elements('[null,[],{"showPrefix":null},{"fontScale":"1"},
    {"fontScale":2.01},{"mode":"bad"},{"splitZoom":2},{"extra":true}]') loop
    begin
      perform public.save_map_draft(v_team,null,v_template,1,jsonb_set(v_styled,'{cells,0,labelStyle}',v_invalid),
        v_location,null,gen_random_uuid());
      raise exception 'The template accepted an invalid cell label override: %',v_invalid;
    exception when invalid_parameter_value then null; end;
  end loop;
  v_result:=public.save_map_draft(v_team,null,v_template,1,v_styled,v_location,null,gen_random_uuid());
  if v_result->'file' is distinct from v_styled or v_result->>'revision' is distinct from '2'
    or not exists(select 1 from public.list_map_draft_versions(v_team,null,v_template) v where v.revision=2 and v.file=v_styled) then
    raise exception 'The saved template revision lost its map label settings.';
  end if;
  v_result:=public.save_map_draft(v_team,null,v_copy,0,v_result->'file',v_location,null,gen_random_uuid());
  if v_result->'file' is distinct from v_styled then raise exception 'Copying lost the saved label settings.'; end if;
  perform public.save_map_draft(v_team,null,v_template,2,v_next,v_location,null,gen_random_uuid());

  v_legacy_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day)->>'published_map_id')::uuid;
  v_styled_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,2,0,gen_random_uuid(),v_day+1)->>'published_map_id')::uuid;
  select template_version_id,template_snapshot into strict v_legacy_version,v_legacy_snapshot from public.event_maps where id=v_legacy_map;
  select template_snapshot into strict v_styled_snapshot from public.event_maps where id=v_styled_map;
  if v_legacy_snapshot ?| array['labelStyle','cellLabelStyles']
    or v_styled_snapshot->'labelStyle' is distinct from v_style
    or v_styled_snapshot->'cellLabelStyles' is distinct from jsonb_build_object('one',v_override)
    or v_styled_snapshot->'cells' is distinct from v_styled->'cells'
    or v_styled_snapshot->'units' is distinct from v_legacy_snapshot->'units'
    or v_styled_snapshot->'zoomRule' is distinct from v_legacy_snapshot->'zoomRule'
    or v_styled_snapshot->'groups' is distinct from v_legacy_snapshot->'groups' then
    raise exception 'Applied revisions lost settings or changed booth geometry, numbering, or prior metadata.';
  end if;
  select jsonb_agg(to_jsonb(b) order by b.normalized_booth_code) into v_booths from public.event_booths b where b.event_map_id=v_legacy_map;
  perform public.add_event_map_template(v_team,v_event,v_template,3);
  v_result:=public.replace_event_map(v_team,v_event,v_legacy_map,v_legacy_version,v_template,3,v_operation);
  select template_snapshot into strict v_replaced_snapshot from public.event_maps where id=v_legacy_map;
  if v_result->>'id' is distinct from v_legacy_map::text
    or public.replace_event_map(v_team,v_event,v_legacy_map,v_legacy_version,v_template,3,v_operation) is distinct from v_result
    or v_replaced_snapshot->'labelStyle' is distinct from v_next_style
    or v_replaced_snapshot->'cellLabelStyles' is distinct from jsonb_build_object('one',v_next_override)
    or v_replaced_snapshot->'units' is distinct from v_legacy_snapshot->'units'
    or v_booths is distinct from (select jsonb_agg(to_jsonb(b) order by b.normalized_booth_code)
      from public.event_booths b where b.event_map_id=v_legacy_map)
    or not exists(select 1 from public.event_maps where id=v_styled_map and template_snapshot=v_styled_snapshot)
    or exists(select 1 from public.event_maps where id in (v_legacy_map,v_styled_map)
      and template_content_hash<>encode(sha256(convert_to(template_snapshot::text,'UTF8')),'hex')) then
    raise exception 'Replacement lost label settings, changed booth identity, or affected another snapshot.';
  end if;
  reset role;
  if not exists(select 1 from private.event_map_replacements where map_id=v_legacy_map
      and previous_map->'template_snapshot'=v_legacy_snapshot and previous_booths=v_booths)
    or not exists(select 1 from public.template_versions v where id=v_legacy_version and label_style is null
      and v_legacy_snapshot=private.event_map_snapshot_json(v.schema_version,v.cells,v.units,v.rules,v.background,v.groups,v.zoom_rule)
      and content_hash=encode(sha256(convert_to(v_legacy_snapshot::text,'UTF8')),'hex')) then
    raise exception 'Replacement rewrote a historical map version or changed the legacy content hash.';
  end if;
end;
$$;

select 'Map labels: draft validation, copy, pinned revisions, independent booth geometry, hashes and replacement passed.' as verification;
rollback;
