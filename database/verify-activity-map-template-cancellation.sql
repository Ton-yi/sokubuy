-- Hosted-compatible verification. All activity fixtures roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_manager uuid:=gen_random_uuid();
  v_runner uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_day date:=date '2099-06-03';
  v_apply uuid:=gen_random_uuid();
  v_cancel uuid:=gen_random_uuid();
  v_save uuid:=gen_random_uuid();
  v_publish uuid;
  v_publish_other uuid;
  v_publish_superseded uuid;
  v_draft uuid;
  v_other_draft uuid;
  v_superseded_draft uuid;
  v_replacement_draft uuid;
  v_other_map jsonb;
  v_saved jsonb;
  v_cancelled jsonb;
  v_applied jsonb;
  v_reapplied jsonb;
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Private template","numbering":{"format":"hyphenated","numberWidth":2},"cells":[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]}';
  v_edited jsonb:=jsonb_set(v_file,'{name}','"Edited activity draft"');
begin
  if has_function_privilege('anon','public.cancel_event_map_template_for_day(uuid,uuid,uuid,uuid,integer,uuid,date)','EXECUTE') then
    raise exception 'An anonymous user can cancel an applied activity template.';
  end if;
  insert into auth.users(id) values(v_owner),(v_manager),(v_runner);
  insert into public.teams(id,name,created_by) values(v_team,'Cancel template fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values
    (v_team,v_owner,'owner','member','Owner'),(v_team,v_manager,'member','event_guest','Activity manager'),
    (v_team,v_runner,'member','member','Runner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Cancel template fixture');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_manager,'lead');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day+2],0);
  perform public.save_map_draft(v_team,null,v_template,0,v_file,v_location,null,gen_random_uuid());

  perform set_config('request.jwt.claim.sub',v_manager::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_manager,'role','authenticated','is_anonymous',false)::text,true);
  v_applied:=public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,0,v_apply,v_day);
  v_draft:=(v_applied->>'draft_id')::uuid;
  v_saved:=public.save_map_draft(v_team,v_event,v_draft,1,v_edited,v_location,null,v_save);
  v_publish:=public.reserve_map_draft_publication(v_team,v_event,v_draft,2);
  v_other_draft:=(public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day+2)->>'draft_id')::uuid;
  v_publish_other:=public.reserve_map_draft_publication(v_team,v_event,v_other_draft,1);
  v_other_map:=public.publish_event_map_for_day(v_team,v_event,v_publish_other,v_venue,v_hall,'East','Published other day',
    v_file->'cells',v_file->'numbering',v_day+2);

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.cancel_event_map_template_for_day(v_team,v_event,v_hall,v_draft,3,v_cancel,v_day);
    raise exception 'A runner cancelled the activity draft.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_manager::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_manager,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.cancel_event_map_template_for_day(v_team,v_event,v_hall,v_draft,2,v_cancel,v_day);
    raise exception 'A stale configuration revision cancelled a newer draft.';
  exception when serialization_failure then null; end;
  begin
    perform public.cancel_event_map_template_for_day(v_team,v_event,v_hall,v_draft,3,v_cancel,null);
    raise exception 'An undated request cancelled a dated configuration.';
  exception when serialization_failure then null; end;
  begin
    perform public.cancel_event_map_template_for_day(v_team,v_event,v_hall,v_other_draft,2,gen_random_uuid(),v_day+2);
    raise exception 'Cancellation removed a published map.';
  exception when unique_violation then null; end;

  v_cancelled:=public.cancel_event_map_template_for_day(v_team,v_event,v_hall,v_draft,3,v_cancel,v_day);
  if v_cancelled->>'hall_id' is distinct from v_hall::text or v_cancelled->>'event_day' is distinct from v_day::text
    or v_cancelled->'configuration_revision' is distinct from '4'::jsonb or v_cancelled->>'draft_id' is not null
    or v_cancelled->>'source_template_id' is not null or v_cancelled->>'published_map_id' is not null then
    raise exception 'Cancellation did not retain the hall as an empty configuration.';
  end if;
  if public.cancel_event_map_template_for_day(v_team,v_event,v_hall,v_draft,3,v_cancel,v_day) is distinct from v_cancelled
    or public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,0,v_apply,v_day) is distinct from v_applied
    or public.save_map_draft(v_team,v_event,v_draft,1,v_edited,v_location,null,v_save) is distinct from v_saved
    or public.publish_event_map_for_day(v_team,v_event,v_publish_other,v_venue,v_hall,'East','Published other day',
      v_file->'cells',v_file->'numbering',v_day+2) is distinct from v_other_map then
    raise exception 'An accepted cancel, apply, save or publication receipt changed after cancellation.';
  end if;
  begin
    perform public.cancel_event_map_template_for_day(v_team,v_event,v_hall,v_other_draft,2,v_cancel,v_day+2);
    raise exception 'A cancellation operation ID was reused for a different draft.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_map_draft(v_team,v_event,v_draft,2,v_edited,v_location,null,gen_random_uuid());
    raise exception 'A stale editor resurrected the cancelled draft.';
  exception when serialization_failure then null; end;
  begin
    perform public.reserve_map_draft_publication(v_team,v_event,v_draft,2);
    raise exception 'An already-cancelled draft received another publish reservation.';
  exception when serialization_failure or invalid_parameter_value then null; end;
  begin
    perform public.publish_event_map_for_day(v_team,v_event,v_publish,v_venue,v_hall,'East','Stale publication',
      v_file->'cells',v_file->'numbering',v_day);
    raise exception 'A previously reserved publish resurrected the cancelled draft.';
  exception when serialization_failure then null; end;
  if exists(select 1 from public.event_maps where (team_id,event_id,event_day)=(v_team,v_event,v_day))
    or not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) c
      where c.event_day=v_day and c.hall_id=v_hall and c.draft_id is null and c.configuration_revision=4)
    or jsonb_array_length(public.list_event_map_templates(v_team,v_event))<>1 then
    raise exception 'Cancelled draft remained active, or its template pin was lost.';
  end if;
  v_reapplied:=public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,4,gen_random_uuid(),v_day);
  if v_reapplied->>'draft_id' is not distinct from v_draft::text
    or v_reapplied->'configuration_revision' is distinct from '5'::jsonb
    or public.cancel_event_map_template_for_day(v_team,v_event,v_hall,v_draft,3,v_cancel,v_day) is distinct from v_cancelled
    or not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) c
      where c.event_day=v_day and c.draft_id=(v_reapplied->>'draft_id')::uuid and c.configuration_revision=5) then
    raise exception 'Reapplying a template was blocked or overwritten by a stale cancel retry.';
  end if;

  -- Applying another template makes the previous, still historical draft
  -- stale even before anyone archives it. Cancelling the replacement must
  -- not let that stale draft fill the now-empty selection again.
  v_superseded_draft:=(v_reapplied->>'draft_id')::uuid;
  v_publish_superseded:=public.reserve_map_draft_publication(v_team,v_event,v_superseded_draft,1);
  v_replacement_draft:=(public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,5,gen_random_uuid(),v_day)->>'draft_id')::uuid;
  perform public.cancel_event_map_template_for_day(v_team,v_event,v_hall,v_replacement_draft,6,gen_random_uuid(),v_day);
  begin
    perform public.save_map_draft(v_team,v_event,v_superseded_draft,1,v_edited,v_location,null,gen_random_uuid());
    raise exception 'A superseded template draft refilled the empty configuration.';
  exception when serialization_failure then null; end;
  begin
    perform public.publish_event_map_for_day(v_team,v_event,v_publish_superseded,v_venue,v_hall,'East','Superseded publication',
      v_file->'cells',v_file->'numbering',v_day);
    raise exception 'An older reserved publication refilled the empty configuration.';
  exception when serialization_failure then null; end;
  if exists(select 1 from public.event_maps where (team_id,event_id,event_day)=(v_team,v_event,v_day))
    or not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) c
      where c.event_day=v_day and c.hall_id=v_hall and c.draft_id is null and c.configuration_revision=7) then
    raise exception 'Stale work changed the empty configuration after cancelling its replacement.';
  end if;
  reset role;
  if (select count(*) from private.map_draft_versions where (team_id,draft_id)=(v_team,v_draft))<>2
    or not exists(select 1 from private.map_drafts where (team_id,id)=(v_team,v_draft) and archived_at is not null)
    or exists(select 1 from public.operation_receipts where (team_id,event_id,op_id)=(v_team,v_event,v_publish)) then
    raise exception 'Cancellation lost historical draft versions or accepted the stale publication.';
  end if;
end;
$$;
select 'Activity template cancellation: day isolation, historical receipts, protected publication and stale editor rejection passed.' as verification;
rollback;
