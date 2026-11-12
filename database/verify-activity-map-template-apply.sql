-- Hosted-compatible verification of attaching a hall as part of applying a template.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_manager uuid:=gen_random_uuid();
  v_runner uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_other_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_wrong_hall uuid:=gen_random_uuid();
  v_other_venue uuid:=gen_random_uuid();
  v_other_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_other_template uuid:=gen_random_uuid();
  v_operation uuid:=gen_random_uuid();
  v_day date:=date '2099-05-03';
  v_first jsonb;
  v_second jsonb;
  v_published jsonb;
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_other_location jsonb:=jsonb_build_object('venueId',v_other_venue,'venueName','Private','hallId',v_other_hall,'hallName','West');
  v_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Reusable first revision","numbering":{"format":"hyphenated","numberWidth":2},"cells":[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]}';
begin
  if has_function_privilege('anon','public.apply_event_map_template_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date)','EXECUTE') then
    raise exception 'An anonymous user can apply an activity map template.';
  end if;
  insert into auth.users(id) values(v_owner),(v_manager),(v_runner);
  insert into public.teams(id,name,created_by) values(v_team,'Activity apply fixture',v_owner),(v_other_team,'Private catalogue fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values
    (v_team,v_owner,'owner','member','Owner'),(v_team,v_manager,'member','event_guest','Activity manager'),
    (v_team,v_runner,'member','member','Runner'),(v_other_team,v_owner,'owner','member','Owner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Template apply fixture');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_manager,'lead');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo'),(v_other_venue,v_other_team,'Private');
  insert into public.halls(id,team_id,venue_id,name) values
    (v_hall,v_team,v_venue,'East'),(v_wrong_hall,v_team,v_venue,'North'),(v_other_hall,v_other_team,v_other_venue,'West');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day+2],0);
  perform public.save_map_draft(v_team,null,v_template,0,v_file,v_location,null,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_template,1,jsonb_set(v_file,'{name}','"Reusable second revision"'),v_location,null,gen_random_uuid());
  perform public.save_map_draft(v_other_team,null,v_other_template,0,v_file,v_other_location,null,gen_random_uuid());

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day);
    raise exception 'A runner attached and applied a map template.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_manager::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_manager,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.apply_event_map_template_for_day(v_team,v_event,v_other_hall,v_other_template,1,0,gen_random_uuid(),v_day);
    raise exception 'An activity manager applied a different team''s template.';
  exception when foreign_key_violation then null; end;
  begin
    perform public.apply_event_map_template_for_day(v_team,v_event,v_wrong_hall,v_template,1,0,gen_random_uuid(),v_day);
    raise exception 'A template was attached to a hall it does not belong to.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day+1);
    raise exception 'A template was attached to a day outside the calendar.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,99,0,gen_random_uuid(),v_day);
    raise exception 'An unavailable template revision attached a hall.';
  exception when foreign_key_violation then null; end;
  if exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event))
    or public.list_event_map_templates(v_team,v_event) is distinct from '[]'::jsonb then
    raise exception 'Rejected operations left halls or template pins behind.';
  end if;

  v_first:=public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,0,v_operation,v_day);
  if v_first->>'event_day' is distinct from v_day::text or v_first->>'hall_id' is distinct from v_hall::text
    or v_first->>'venue_id' is distinct from v_venue::text or v_first->'configuration_revision' is distinct from '2'::jsonb
    or v_first->'source_template_revision' is distinct from '1'::jsonb or v_first->'draft'->'file' is distinct from v_file
    or v_first->>'draft_id' is null then
    raise exception 'The hall, venue, or exact template revision did not survive the atomic apply.';
  end if;
  if public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,0,v_operation,v_day) is distinct from v_first then
    raise exception 'Retry changed the attached hall or draft.';
  end if;
  begin
    perform public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,0,v_operation,v_day+2);
    raise exception 'A successful operation ID was reused for a different day.';
  exception when invalid_parameter_value then null; end;

  v_published:=public.publish_event_map_for_day(v_team,v_event,gen_random_uuid(),v_venue,v_hall,'East','Published first day',
    v_file->'cells',v_file->'numbering',v_day);
  begin
    perform public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,2,2,gen_random_uuid(),v_day);
    raise exception 'Applying a template replaced a published map.';
  exception when unique_violation then null; end;

  perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_day+2);
  begin
    perform public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,2,0,gen_random_uuid(),v_day+2);
    raise exception 'A stale unconfigured state overwrote the current day configuration.';
  exception when serialization_failure then null; end;
  v_second:=public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,2,1,gen_random_uuid(),v_day+2);
  if v_second->'source_template_revision' is distinct from '2'::jsonb
    or v_second->>'draft_id' is not distinct from v_first->>'draft_id'
    or (select count(*) from public.list_event_map_configuration_for_days(v_team,v_event))<>2
    or not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) c
      where c.event_day=v_day and c.published_map_id=(v_published->>'id')::uuid and c.source_template_revision=1)
    or (select array_agg((p->>'revision')::integer order by (p->>'revision')::integer)
      from jsonb_array_elements(public.list_event_map_templates(v_team,v_event)) p) is distinct from array[1,2] then
    raise exception 'Days did not retain independent map configurations and exact pinned versions.';
  end if;
  reset role;
end;
$$;
select 'Activity template auto-attach: exact versions, atomic hall setup, replay, permissions and separate day maps passed.' as verification;
rollback;
