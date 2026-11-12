-- Exercise the single activity-map command against real SQL. All fixtures roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.apply_map_test_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_manager uuid:=gen_random_uuid();
  v_first_guest uuid:=gen_random_uuid();
  v_second_guest uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_other_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_legacy_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_wrong_hall uuid:=gen_random_uuid();
  v_foreign_venue uuid:=gen_random_uuid();
  v_foreign_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_empty_template uuid:=gen_random_uuid();
  v_missing_image_template uuid:=gen_random_uuid();
  v_foreign_template uuid:=gen_random_uuid();
  v_legacy_draft uuid:=gen_random_uuid();
  v_operation uuid:=gen_random_uuid();
  v_missing_image_operation uuid:=gen_random_uuid();
  v_empty_operation uuid:=gen_random_uuid();
  v_first_day date:=date '2099-09-03';
  v_second_day date:=v_first_day+2;
  v_hash text:=repeat('a',64);
  v_unavailable_hash text:=repeat('b',64);
  v_other_hash text:=repeat('c',64);
  v_path text:=v_team::text||'/'||v_team::text||'/template/'||v_hash;
  v_unavailable_path text:=v_team::text||'/'||v_team::text||'/template/'||v_unavailable_hash;
  v_other_path text:=v_team::text||'/'||v_team::text||'/template/'||v_other_hash;
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_foreign_location jsonb:=jsonb_build_object('venueId',v_foreign_venue,'venueName','Private','hallId',v_foreign_hall,'hallName','West');
  v_file constant jsonb:='{
    "format":"stallrun.map-template.v1","name":"Saved first revision","numbering":{"format":"hyphenated","numberWidth":2},
    "cells":[
      {"id":"a","prefix":"A","number":1,"split":"double","splitDirection":"diagonal","splitReversed":true,"geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
      {"id":"b","prefix":"A","number":2,"split":"single","geometry":{"x":0.4,"y":0.1,"width":0.1,"height":0.1}}
    ],
    "groups":[{"id":"row","name":"Row","cellIds":["a","b"]}]
  }';
  v_background constant jsonb:='{"name":"private-map.png","width":1000,"height":600,"opacity":0.8}';
  v_image_file jsonb:=v_file||jsonb_build_object('background',v_background);
  v_second_file jsonb:=jsonb_set(v_file,'{name}','"Saved second revision"');
  v_first jsonb;
  v_second jsonb;
  v_legacy jsonb;
  v_first_map uuid;
  v_second_map uuid;
  v_first_version uuid;
  v_first_booth uuid;
  v_legacy_config_revision integer;
begin
  if not has_function_privilege('authenticated','public.apply_activity_map_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date)','EXECUTE')
    or has_function_privilege('anon','public.apply_activity_map_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date)','EXECUTE')
    or exists (
      select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname in ('apply_event_map_template','apply_event_map_template_for_day',
        'publish_event_map','publish_event_map_for_day','reserve_map_draft_publication')
        and has_function_privilege('authenticated',p.oid,'EXECUTE')
    ) then
    raise exception 'Map activation exposes an unauthorized or retired command.';
  end if;

  insert into auth.users(id) values(v_owner),(v_manager),(v_first_guest),(v_second_guest);
  insert into public.teams(id,name,created_by) values(v_team,'Single map apply fixture',v_owner),(v_other_team,'Private catalogue fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values
    (v_team,v_owner,'owner','member','Owner'),(v_team,v_manager,'member','event_guest','Activity manager'),
    (v_team,v_first_guest,'member','event_guest','First day guest'),(v_team,v_second_guest,'member','event_guest','Second day guest'),
    (v_other_team,v_owner,'owner','member','Owner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Two-day map apply'),(v_legacy_event,v_team,'Previously edited activity');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_manager,'lead');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo'),(v_foreign_venue,v_other_team,'Private');
  insert into public.halls(id,team_id,venue_id,name) values
    (v_hall,v_team,v_venue,'East'),(v_wrong_hall,v_team,v_venue,'North'),(v_foreign_hall,v_other_team,v_foreign_venue,'West');

  set local role authenticated;
  perform pg_temp.apply_map_test_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_first_day,v_second_day],0);
  insert into storage.objects(bucket_id,name,owner_id,metadata) values
    ('stallrun-map-drafts',v_path,v_owner::text,'{"size":1234,"mimetype":"image/png"}'),
    ('stallrun-map-drafts',v_unavailable_path,v_owner::text,'{"size":1234,"mimetype":"image/png"}'),
    ('stallrun-map-drafts',v_other_path,v_owner::text,'{"size":1234,"mimetype":"image/png"}');
  perform public.save_map_draft(v_team,null,v_template,0,v_image_file,v_location,v_hash,gen_random_uuid(),v_path);
  perform public.save_map_draft(v_team,null,v_template,1,v_second_file,v_location,null,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_empty_template,0,v_file||'{"cells":[],"groups":[]}',v_location,null,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_missing_image_template,0,v_image_file,v_location,v_unavailable_hash,gen_random_uuid(),v_unavailable_path);
  perform public.save_map_draft(v_other_team,null,v_foreign_template,0,v_file,v_foreign_location,null,gen_random_uuid());
  perform public.save_map_draft(v_team,v_legacy_event,v_legacy_draft,0,v_file,v_location,null,gen_random_uuid());
  perform public.save_map_draft(v_team,v_legacy_event,v_legacy_draft,1,v_second_file,v_location,null,gen_random_uuid());
  select configuration_revision into strict v_legacy_config_revision
    from public.list_event_map_configuration_for_days(v_team,v_legacy_event) where hall_id=v_hall;

  reset role;
  update storage.objects set archived_at=now() where bucket_id='stallrun-map-drafts' and name=v_unavailable_path;
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_first_guest,v_first_day),(v_team,v_event,v_second_guest,v_second_day);
  set local role authenticated;

  perform pg_temp.apply_map_test_actor(v_first_guest);
  begin
    perform public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_first_day);
    raise exception 'A day guest applied an activity map.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.apply_map_test_actor(v_manager);
  begin
    perform public.apply_activity_map_for_day(v_team,v_legacy_event,v_hall,v_template,1,0,gen_random_uuid(),null);
    raise exception 'A manager applied a map to another activity.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.apply_activity_map_for_day(v_team,v_event,v_hall,v_foreign_template,1,0,gen_random_uuid(),v_first_day);
    raise exception 'A manager applied a different team''s template.';
  exception when foreign_key_violation then null; end;
  begin
    perform public.apply_activity_map_for_day(v_team,v_event,v_wrong_hall,v_template,1,0,gen_random_uuid(),v_first_day);
    raise exception 'A saved template was applied to the wrong hall.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_first_day+1);
    raise exception 'A map was applied to a date outside the activity calendar.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),null);
    raise exception 'An unspecified date applied a map to a multi-day activity.';
  exception when serialization_failure then null; end;
  begin
    perform public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,99,0,gen_random_uuid(),v_first_day);
    raise exception 'An unavailable saved revision was applied.';
  exception when foreign_key_violation then null; end;
  begin
    perform public.apply_activity_map_for_day(v_team,v_event,v_hall,v_missing_image_template,1,0,v_missing_image_operation,v_first_day);
    raise exception 'A map with an unavailable image was applied.';
  exception when foreign_key_violation then null; end;
  begin
    perform public.apply_activity_map_for_day(v_team,v_event,v_hall,v_empty_template,1,0,v_empty_operation,v_first_day);
    raise exception 'An empty map was applied.';
  exception when invalid_parameter_value then null; end;

  reset role;
  if exists(select 1 from private.event_map_halls where team_id=v_team and event_id=v_event)
    or exists(select 1 from private.map_drafts where team_id=v_team and event_id=v_event)
    or exists(select 1 from public.event_maps where team_id=v_team and event_id=v_event)
    or exists(select 1 from private.map_asset_command_receipts where team_id=v_team and operation_id in(v_empty_operation,v_missing_image_operation))
    or exists(select 1 from public.operation_receipts where team_id=v_team and op_id in(v_empty_operation,v_missing_image_operation)) then
    raise exception 'A rejected operation left a hall, draft, map or receipt behind.';
  end if;
  set local role authenticated;
  perform pg_temp.apply_map_test_actor(v_manager);

  v_first:=public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,v_operation,v_first_day);
  v_first_map:=(v_first->>'published_map_id')::uuid;
  if v_first_map is null or v_first->>'event_day' is distinct from v_first_day::text
    or v_first->>'hall_id' is distinct from v_hall::text or v_first->>'venue_id' is distinct from v_venue::text
    or v_first->'configuration_revision' is distinct from '2'::jsonb or v_first->>'source_template_id' is distinct from v_template::text
    or v_first->'source_template_revision' is distinct from '1'::jsonb or v_first->'booth_count' is distinct from '3'::jsonb
    or v_first->>'draft_id' is not null or v_first->>'draft_revision' is not null or v_first->>'draft' is not null
    or not exists(select 1 from public.event_maps m where (m.team_id,m.event_id,m.id,m.hall_id,m.event_day)=(v_team,v_event,v_first_map,v_hall,v_first_day)
      and m.name='Saved first revision' and m.template_snapshot->'cells'=v_file->'cells' and m.template_snapshot->'groups'=v_file->'groups'
      and m.template_snapshot->'background'=v_background||jsonb_build_object('path',v_path,'bucket','stallrun-map-drafts'))
    or (select array_agg(normalized_booth_code order by normalized_booth_code) from public.event_booths where event_map_id=v_first_map)
      is distinct from array['A-01a','A-01b','A-02'] then
    raise exception 'Applying once did not create the exact live hall map, booths, background and source: %',v_first;
  end if;
  if public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,v_operation,v_first_day) is distinct from v_first then
    raise exception 'Retry returned a different map or configuration.';
  end if;
  begin
    perform public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,2,0,v_operation,v_first_day);
    raise exception 'A successful operation ID was reused with a different source revision.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,2,0,gen_random_uuid(),v_first_day);
    raise exception 'A stale hall configuration overwrote the live map.';
  exception when serialization_failure then null; end;
  begin
    perform public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,2,2,gen_random_uuid(),v_first_day);
    raise exception 'Initial application silently replaced a live map.';
  exception when unique_violation then null; end;

  v_second:=public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,2,0,gen_random_uuid(),v_second_day);
  v_second_map:=(v_second->>'published_map_id')::uuid;
  if v_second_map is null or v_second_map=v_first_map
    or not exists(select 1 from public.event_maps m where (m.id,m.event_day)=(v_second_map,v_second_day) and m.name='Saved second revision')
    or (select count(*) from public.list_applied_activity_map_templates(v_team,v_event)
      where hall_id=v_hall and published and template->>'id'=v_template::text)<>2 then
    raise exception 'Independent dates or catalogue pins were lost.';
  end if;

  perform pg_temp.apply_map_test_actor(v_first_guest);
  if not exists(select 1 from public.event_maps where id=v_first_map)
    or exists(select 1 from public.event_maps where id=v_second_map)
    or not exists(select 1 from storage.objects where bucket_id='stallrun-map-drafts' and name=v_path)
    or exists(select 1 from storage.objects where bucket_id='stallrun-map-drafts' and name=v_other_path) then
    raise exception 'The first-day guest could not read the applied image, or could read unrelated activity assets.';
  end if;
  perform pg_temp.apply_map_test_actor(v_second_guest);
  if not exists(select 1 from public.event_maps where id=v_second_map)
    or exists(select 1 from public.event_maps where id=v_first_map)
    or exists(select 1 from storage.objects where bucket_id='stallrun-map-drafts' and name=v_path) then
    raise exception 'A guest scoped to another date could read the applied image or map.';
  end if;

  perform pg_temp.apply_map_test_actor(v_owner);
  select template_version_id into strict v_first_version from public.event_maps where id=v_first_map;
  select id into strict v_first_booth from public.event_booths where event_map_id=v_first_map and normalized_booth_code='A-02';
  perform public.add_event_map_template(v_team,v_event,v_template,2);
  perform public.replace_event_map(v_team,v_event,v_first_map,v_first_version,v_template,2,gen_random_uuid());
  if not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) c
      where (c.event_day,c.published_map_id,c.source_template_revision)=(v_first_day,v_first_map,2))
    or not exists(select 1 from public.list_applied_activity_map_templates(v_team,v_event)
      where event_day=v_first_day and published and template->>'revision'='2')
    or not exists(select 1 from public.event_booths where id=v_first_booth and event_map_id=v_first_map)
    or not exists(select 1 from public.event_maps where id=v_first_map and template_version_id<>v_first_version and name='Saved second revision') then
    raise exception 'Replacing the applied map lost its identity, booth identity or effective source.';
  end if;
  perform pg_temp.apply_map_test_actor(v_first_guest);
  if exists(select 1 from storage.objects where bucket_id='stallrun-map-drafts' and name=v_path) then
    raise exception 'A day guest retained access to an image no longer referenced by their activity maps.';
  end if;

  perform pg_temp.apply_map_test_actor(v_owner);
  begin
    perform public.apply_activity_map_for_day(v_team,v_legacy_event,v_hall,v_legacy_draft,1,v_legacy_config_revision,gen_random_uuid(),null);
    raise exception 'An older revision of the editable activity draft was applied.';
  exception when serialization_failure then null; end;
  v_legacy:=public.apply_activity_map_for_day(v_team,v_legacy_event,v_hall,v_legacy_draft,2,v_legacy_config_revision,gen_random_uuid(),null);
  if v_legacy->>'draft_id' is not null or v_legacy->>'draft_revision' is not null or v_legacy->>'draft' is not null
    or not exists(select 1 from public.event_maps m where m.id=(v_legacy->>'published_map_id')::uuid
      and m.event_id=v_legacy_event and m.event_day is null and m.name='Saved second revision') then
    raise exception 'Applying an edited activity draft lost its exact contents or identity.';
  end if;
  reset role;
  if exists(select 1 from storage.objects where bucket_id='stallrun-event-maps' and split_part(name,'/',1)=v_team::text)
    or exists(select 1 from private.map_drafts where team_id=v_team and event_id=v_event) then
    raise exception 'One-step application unexpectedly copied a saved background or created an activity draft.';
  end if;
  if not exists(select 1 from private.event_map_halls
      where (team_id,event_id,hall_id,draft_id)=(v_team,v_legacy_event,v_hall,v_legacy_draft))
    or not exists(select 1 from private.map_draft_versions where (team_id,draft_id,revision)=(v_team,v_legacy_draft,2)) then
    raise exception 'Applying a historical draft removed its saved history.';
  end if;
end $$;

select 'One-step activity map apply: atomic live map, exact revisions, legacy draft, retry, rollback and day-scoped image access passed.' as verification;
rollback;
