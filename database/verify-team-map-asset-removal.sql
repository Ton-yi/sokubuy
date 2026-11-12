-- Verify catalogue removals and their historical boundaries; roll back all data.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.map_removal_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_member uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_other_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_empty_venue uuid:=gen_random_uuid();
  v_room_venue uuid:=gen_random_uuid();
  v_foreign_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_empty_hall uuid:=gen_random_uuid();
  v_room_hall uuid:=gen_random_uuid();
  v_new_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_old_template uuid:=gen_random_uuid();
  v_new_template uuid:=gen_random_uuid();
  v_day1 date:='2099-06-10';
  v_day2 date:='2099-06-12';
  v_save uuid:=gen_random_uuid();
  v_apply uuid:=gen_random_uuid();
  v_attach uuid:=gen_random_uuid();
  v_delete_venue uuid:=gen_random_uuid();
  v_delete_template uuid:=gen_random_uuid();
  v_old_copy uuid;
  v_current_copy uuid;
  v_map uuid;
  v_published_version uuid;
  v_result jsonb;
  v_receipt jsonb;
  v_attach_receipt jsonb;
  v_apply_receipt jsonb;
  v_save_receipt jsonb;
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Venue','hallId',v_hall,'hallName','Hall');
  v_empty_location jsonb:=jsonb_build_object('venueId',v_empty_venue,'venueName','Empty venue','hallId',v_empty_hall,'hallName','Empty hall');
  v_cells constant jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]';
  v_rules constant jsonb:='{"format":"hyphenated","numberWidth":2}';
  v_file jsonb:=jsonb_build_object('format','stallrun.map-template.v1','name','Saved layout','numbering',v_rules,'cells',v_cells);
begin
  if has_function_privilege('anon','public.delete_team_map_asset(uuid,text,uuid,integer,uuid)','EXECUTE') then
    raise exception 'The catalogue removal command is exposed to anonymous users.';
  end if;
  insert into auth.users(id) values(v_owner),(v_member);
  insert into public.teams(id,name,created_by) values(v_team,'Catalogue removal fixture',v_owner),(v_other_team,'Other team',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (v_team,v_owner,'owner','Owner'),(v_team,v_member,'member','Regular');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Catalogue removal activity');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Venue'),(v_empty_venue,v_team,'Empty venue'),
    (v_room_venue,v_team,'Room venue'),(v_foreign_venue,v_other_team,'Foreign venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Hall'),
    (v_empty_hall,v_team,v_empty_venue,'Empty hall'),(v_room_hall,v_team,v_room_venue,'Room hall');

  set local role authenticated;
  perform pg_temp.map_removal_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day1,v_day2],0);
  v_save_receipt:=public.save_map_draft(v_team,null,v_template,0,v_file,v_location,null,v_save);
  if public.delete_team_map_asset(v_team,'venue',v_venue,1,v_delete_venue)->>'reason' is distinct from 'venue_has_halls'
    or public.delete_team_map_asset(v_team,'hall',v_hall,1,gen_random_uuid())->>'reason' is distinct from 'hall_has_templates' then
    raise exception 'An active child hall or template did not protect its parent.';
  end if;
  begin
    perform public.delete_team_map_asset(v_team,'template',v_template,2,gen_random_uuid());
    raise exception 'A stale revision archived a newer template.';
  exception when serialization_failure then null; end;
  begin
    perform public.delete_team_map_asset(v_team,'venue',v_foreign_venue,1,gen_random_uuid());
    raise exception 'A venue from another team was archived.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.map_removal_actor(v_member);
  begin
    perform public.delete_team_map_asset(v_team,'template',v_template,1,gen_random_uuid());
    raise exception 'A regular team member archived a template.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.map_removal_actor(v_owner);
  v_apply_receipt:=public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,0,v_apply,v_day1);
  v_map:=(public.publish_event_map_for_day(v_team,v_event,gen_random_uuid(),v_venue,v_hall,'Hall','Published map',v_cells,v_rules,v_day1)->>'id')::uuid;
  v_receipt:=public.delete_team_map_asset(v_team,'template',v_template,1,v_delete_template);
  if v_receipt->>'removed' is distinct from 'true'
    or public.delete_team_map_asset(v_team,'template',v_template,1,v_delete_template) is distinct from v_receipt
    or public.list_event_map_templates(v_team,v_event) is distinct from '[]'::jsonb
    or public.list_activity_map_assets(v_team,v_event)->'templates' is distinct from '[]'::jsonb
    or exists(select 1 from public.list_map_drafts(v_team,null) where id=v_template)
    or exists(select 1 from public.list_map_draft_versions(v_team,null,v_template)) then
    raise exception 'Removed template remains in a picker or its delete replay differs.';
  end if;
  if public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,0,v_apply,v_day1) is distinct from v_apply_receipt
    or public.save_map_draft(v_team,null,v_template,0,v_file,v_location,null,v_save) is distinct from v_save_receipt
    or not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event)
      where hall_id=v_hall and published_map_id=v_map and source_template_id=v_template) then
    raise exception 'Retiring a team template erased an applied source or a committed operation receipt.';
  end if;
  begin
    perform public.add_event_map_template(v_team,v_event,v_template,1);
    raise exception 'A removed template was pinned.';
  exception when foreign_key_violation then null; end;
  begin
    perform public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day2);
    raise exception 'A removed template was applied to another day.';
  exception when foreign_key_violation then null; end;
  begin
    perform public.preview_event_map_replacement(v_team,v_event,v_map,v_template,1);
    raise exception 'A removed source remained usable for replacement.';
  exception when foreign_key_violation then null; end;
  select m.template_version_id into strict v_published_version from public.event_maps m where m.id=v_map;
  begin
    perform public.replace_event_map(v_team,v_event,v_map,v_published_version,v_template,1,gen_random_uuid());
    raise exception 'A removed source was used to replace a published map.';
  exception when foreign_key_violation then null; end;
  begin
    perform public.save_map_draft(v_team,null,v_template,1,v_file,v_location,null,gen_random_uuid());
    raise exception 'A stale editor updated a removed template.';
  exception when serialization_failure then null; end;
  if public.delete_team_map_asset(v_team,'hall',v_hall,1,gen_random_uuid())->>'reason' is distinct from 'hall_used_by_activity' then
    raise exception 'A published active activity hall could be archived.';
  end if;

  perform public.attach_event_map_hall_for_day(v_team,v_event,v_room_hall,gen_random_uuid(),v_day2);
  perform public.create_named_field_chat_venue_room(v_team,v_event,v_day2,v_room_venue,'Room',v_owner);
  if public.delete_team_map_asset(v_team,'hall',v_room_hall,1,gen_random_uuid())->>'reason' is distinct from 'hall_used_by_activity' then
    raise exception 'A hall in use by a venue chat could be archived.';
  end if;

  v_attach_receipt:=public.attach_event_map_hall_for_day(v_team,v_event,v_empty_hall,v_attach,v_day1);
  perform public.save_map_draft(v_team,null,v_old_template,0,v_file,v_empty_location,null,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_new_template,0,v_file,v_empty_location,null,gen_random_uuid());
  v_old_copy:=(public.apply_event_map_template_for_day(v_team,v_event,v_empty_hall,v_old_template,1,1,gen_random_uuid(),v_day1)->>'draft_id')::uuid;
  v_current_copy:=(public.apply_event_map_template_for_day(v_team,v_event,v_empty_hall,v_new_template,1,2,gen_random_uuid(),v_day1)->>'draft_id')::uuid;
  begin
    perform public.save_map_draft(v_team,v_event,v_old_copy,1,v_file,v_empty_location,null,gen_random_uuid());
    raise exception 'The old editor could save a superseded applied copy.';
  exception when serialization_failure then null; end;
  reset role;
  -- Mirror the cancellation result while keeping this archive fixture usable
  -- before the independent cancellation command migration is applied.
  update private.map_drafts set archived_at=clock_timestamp() where id=v_current_copy;
  update private.event_map_halls set draft_id=null,revision=revision+1
    where (team_id,event_id,hall_id,event_day)=(v_team,v_event,v_empty_hall,v_day1);
  set local role authenticated;
  perform pg_temp.map_removal_actor(v_owner);
  perform public.delete_team_map_asset(v_team,'template',v_old_template,1,gen_random_uuid());
  perform public.delete_team_map_asset(v_team,'template',v_new_template,1,gen_random_uuid());
  v_result:=public.delete_team_map_asset(v_team,'hall',v_empty_hall,1,gen_random_uuid());
  if v_result->>'removed' is distinct from 'true' or v_result->>'detachedEmptyDays' is distinct from '1'
    or exists(select 1 from public.list_map_halls(v_team,v_empty_venue) where id=v_empty_hall)
    or exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) where hall_id=v_empty_hall)
    or public.attach_event_map_hall_for_day(v_team,v_event,v_empty_hall,v_attach,v_day1) is distinct from v_attach_receipt then
    raise exception 'The empty hall could not retire or its original attachment receipt changed.';
  end if;
  begin
    perform public.attach_event_map_hall_for_day(v_team,v_event,v_empty_hall,gen_random_uuid(),v_day2);
    raise exception 'An archived hall was attached to a new activity day.';
  exception when foreign_key_violation then null; end;
  perform public.save_map_hall(v_team,v_empty_venue,v_new_hall,0,'Empty hall',gen_random_uuid());
  if (public.publish_event_map_for_day(v_team,v_event,gen_random_uuid(),v_empty_venue,gen_random_uuid(),
      'Empty hall','New hall publication',v_cells,v_rules,v_day2)->>'hall_id')::uuid is distinct from v_new_hall then
    raise exception 'The same-name active replacement hall was not selected for publication.';
  end if;
  reset role;

  update public.events set status='closed' where id=v_event;
  set local role authenticated;
  perform pg_temp.map_removal_actor(v_owner);
  v_result:=public.delete_team_map_asset(v_team,'hall',v_hall,1,gen_random_uuid());
  if v_result->>'removed' is distinct from 'true' then
    raise exception 'A completed activity hall could not be archived.';
  end if;
  v_result:=public.delete_team_map_asset(v_team,'venue',v_venue,1,v_delete_venue);
  if v_result->>'removed' is distinct from 'true'
    or not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) where hall_id=v_hall and published_map_id=v_map)
    or not exists(select 1 from public.get_venue_event_history(v_team,v_venue) where id=v_event) then
    raise exception 'The completed activity prevented catalogue removal or lost its map and venue history.';
  end if;
  begin
    perform public.save_map_hall(v_team,v_venue,gen_random_uuid(),0,'New hall in archived venue',gen_random_uuid());
    raise exception 'An archived venue accepted a new hall.';
  exception when foreign_key_violation then null; end;
  reset role;

  if not exists(select 1 from private.map_draft_versions where (team_id,draft_id,revision)=(v_team,v_template,1))
    or not exists(select 1 from private.activity_map_templates where (team_id,event_id,template_id,template_revision)=(v_team,v_event,v_template,1))
    or not exists(select 1 from private.map_drafts where id=v_old_copy and archived_at is null)
    or exists(select 1 from private.event_map_halls where (team_id,event_id,hall_id)=(v_team,v_event,v_empty_hall)) then
    raise exception 'Archive rewrote historical drafts or left an empty operational configuration.';
  end if;
end $$;

select 'Team map removal: scoped permissions, immutable history, blocked dependencies, empty attachments, name reuse and replay passed.' as verification;
rollback;
