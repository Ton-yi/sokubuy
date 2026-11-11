-- Exercise dated map isolation without retaining any test accounts or activity records.
begin;
do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_runner uuid:=gen_random_uuid();
  v_outsider uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_source uuid:=gen_random_uuid();
  v_legacy_op uuid:=gen_random_uuid();
  v_attach_op uuid:=gen_random_uuid();
  v_first date:=date '2030-05-03';
  v_second date:=date '2030-05-06';
  v_extra date:=date '2030-05-09';
  v_legacy_map jsonb;
  v_legacy_snapshot jsonb;
  v_legacy_receipt jsonb;
  v_new_map jsonb;
  v_calendar jsonb;
  v_config jsonb;
  v_draft uuid;
  v_publication uuid;
  v_cells jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]';
  v_rules jsonb:='{"format":"hyphenated","numberWidth":2}';
  v_file jsonb;
  v_location jsonb;
begin
  if has_function_privilege('anon','public.get_event_days(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.set_event_days(uuid,uuid,date[],bigint)','EXECUTE')
    or has_table_privilege('authenticated','public.event_days','INSERT') then
    raise exception 'Activity calendar unexpectedly exposed to anonymous reads or direct writes.';
  end if;
  insert into auth.users(id) values(v_owner),(v_runner),(v_outsider);
  insert into public.teams(id,name,created_by) values(v_team,'Calendar rollback fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (v_team,v_owner,'owner','Owner'),(v_team,v_runner,'member','Runner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Separate activity dates');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (v_team,v_event,v_owner,'lead'),(v_team,v_event,v_runner,'runner');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'東１２３');
  v_location:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','東１２３');
  v_file:=jsonb_build_object('format','stallrun.map-template.v1','name','Reusable date map','numbering',v_rules,'cells',v_cells);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  set local role authenticated;
  perform public.save_map_draft(v_team,null,v_source,0,v_file,v_location,null,gen_random_uuid());
  v_legacy_map:=public.publish_event_map(v_team,v_event,v_legacy_op,v_venue,v_hall,'東１２３','Undated fixture',v_cells,v_rules);
  select m.template_snapshot into strict v_legacy_snapshot from public.event_maps m where m.id=(v_legacy_map->>'id')::uuid;
  select to_jsonb(r) into strict v_legacy_receipt from public.operation_receipts r where r.op_id=v_legacy_op;
  if public.get_event_days(v_team,v_event) is distinct from '{"days":[],"revision":"0"}'::jsonb then
    raise exception 'An undated event was assigned an arbitrary activity date.';
  end if;
  v_calendar:=public.set_event_days(v_team,v_event,array[v_second,v_first],0);
  if v_calendar is distinct from jsonb_build_object('days',jsonb_build_array(v_first,v_second),'revision','1')
    or public.set_event_days(v_team,v_event,array[v_first,v_second],0) is distinct from v_calendar then
    raise exception 'Calendar lost nonconsecutive dates, order or idempotent retries.';
  end if;
  if public.publish_event_map(v_team,v_event,v_legacy_op,v_venue,v_hall,'東１２３','Undated fixture',v_cells,v_rules) is distinct from v_legacy_map
    or not exists(select 1 from public.event_maps m where m.id=(v_legacy_map->>'id')::uuid and m.event_day=v_first and m.template_snapshot=v_legacy_snapshot)
    or not exists(select 1 from public.operation_receipts r where r.op_id=v_legacy_op and to_jsonb(r)=v_legacy_receipt) then
    raise exception 'Legacy adoption changed the publication identity, snapshot, or receipt.';
  end if;
  begin
    perform public.set_event_days(v_team,v_event,array[v_first,v_second,v_extra],0);
    raise exception 'An outdated date revision replaced the current calendar.';
  exception when serialization_failure then null; end;
  begin
    perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_first+1);
    raise exception 'A map attached to a gap in the event calendar.';
  exception when invalid_parameter_value then null; end;
  v_config:=public.attach_event_map_hall_for_day(v_team,v_event,v_hall,v_attach_op,v_second);
  if v_config->>'event_day' is distinct from v_second::text or v_config->>'published_map_id' is not null
    or public.attach_event_map_hall_for_day(v_team,v_event,v_hall,v_attach_op,v_second) is distinct from v_config then
    raise exception 'Second day inherited first day publication or lost attach retry.';
  end if;
  begin
    perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,v_attach_op,v_first);
    raise exception 'A map operation ID was reused for a different activity date.';
  exception when invalid_parameter_value then null; end;
  v_config:=public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_source,1,
    (v_config->>'configuration_revision')::integer,gen_random_uuid(),v_second);
  v_draft:=(v_config->>'draft_id')::uuid;
  perform public.save_map_draft(v_team,v_event,v_draft,1,v_file,v_location,null,gen_random_uuid());
  v_publication:=public.reserve_map_draft_publication(v_team,v_event,v_draft,2);
  begin
    perform public.publish_event_map_for_day(v_team,v_event,v_publication,v_venue,v_hall,'東１２３','Second date',v_cells,v_rules,v_first);
    raise exception 'A reserved draft could publish to the wrong date.';
  exception when invalid_parameter_value then null; end;
  v_new_map:=public.publish_event_map_for_day(v_team,v_event,v_publication,v_venue,v_hall,'東１２３','Second date',v_cells,v_rules,v_second);
  if v_new_map->>'id'=v_legacy_map->>'id' or v_new_map->>'event_day' is distinct from v_second::text
    or not exists(select 1 from public.event_maps m where m.id=(v_new_map->>'id')::uuid and m.event_day=v_second and m.hall_id=v_hall)
    or (select count(*) from public.event_booths b where b.event_map_id in ((v_new_map->>'id')::uuid,(v_legacy_map->>'id')::uuid))<>2
    or (select count(*) from public.list_event_map_configuration_for_days(v_team,v_event))<>2
    or (select count(*) from public.list_event_map_configuration(v_team,v_event))<>1 then
    raise exception 'Same hall on two dates did not keep independent maps, booths, and legacy reads.';
  end if;
  begin
    perform public.set_event_days(v_team,v_event,array[v_second],1);
    raise exception 'A date was removed from underneath a frozen map.';
  exception when foreign_key_violation then null; end;
  reset role;
  begin
    update public.event_maps m set event_day=v_first where m.id=(v_new_map->>'id')::uuid;
    raise exception 'A published date was moved silently.';
  exception when object_not_in_prerequisite_state then null; end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  set local role authenticated;
  if public.get_event_days(v_team,v_event) is distinct from v_calendar then raise exception 'Runner cannot see their activity calendar.'; end if;
  begin
    perform public.set_event_days(v_team,v_event,array[v_first,v_second,v_extra],1);
    raise exception 'A runner changed the activity calendar.';
  exception when insufficient_privilege then null; end;
  reset role;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_outsider,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',v_outsider::text,true);
  set local role authenticated;
  if exists(select 1 from public.event_days where event_id=v_event) then raise exception 'Cross-activity date leaked through RLS.'; end if;
  begin
    perform public.get_event_days(v_team,v_event);
    raise exception 'Cross-activity date leaked through RPC.';
  exception when insufficient_privilege then null; end;
  reset role;
end;
$$;
rollback;
select 'Event days: nonconsecutive dates, legacy adoption, distinct hall maps, retries and role boundaries passed.' as verification;
