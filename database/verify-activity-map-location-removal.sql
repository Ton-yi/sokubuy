-- Hosted-compatible verification. All activity fixtures roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.activity_location_removal_actor(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
$$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_manager uuid:=gen_random_uuid();
  v_runner uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_foreign_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_other_event uuid:=gen_random_uuid();
  v_empty_venue uuid:=gen_random_uuid();
  v_protected_venue uuid:=gen_random_uuid();
  v_chat_venue uuid:=gen_random_uuid();
  v_implicit_venue uuid:=gen_random_uuid();
  v_foreign_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_second_hall uuid:=gen_random_uuid();
  v_draft_hall uuid:=gen_random_uuid();
  v_live_hall uuid:=gen_random_uuid();
  v_task_hall uuid:=gen_random_uuid();
  v_chat_hall uuid:=gen_random_uuid();
  v_alt_chat_hall uuid:=gen_random_uuid();
  v_implicit_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_day date:=date '2099-09-01';
  v_receipt_id uuid:=gen_random_uuid();
  v_request uuid:=gen_random_uuid();
  v_receipt jsonb;
  v_draft jsonb;
  v_map jsonb;
  v_booth uuid;
  v_room uuid;
  v_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Reusable template","numbering":{"format":"hyphenated","numberWidth":2},"cells":[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]}';
begin
  if has_function_privilege('anon','public.detach_activity_map_location(uuid,uuid,text,uuid,uuid)','EXECUTE') then
    raise exception 'An anonymous role received activity detachment permissions.';
  end if;
  insert into auth.users(id) values(v_owner),(v_manager),(v_runner);
  insert into public.teams(id,name,created_by) values
    (v_team,'Detach activity location fixture',v_owner),(v_foreign_team,'Foreign venue fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values
    (v_team,v_owner,'owner','member','Owner'),(v_team,v_manager,'member','event_guest','Activity manager'),
    (v_team,v_runner,'member','member','Runner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Detach location'),(v_other_event,v_team,'Other activity');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_manager,'lead');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day),(v_team,v_event,v_day+2),(v_team,v_other_event,v_day);
  insert into public.venues(id,team_id,name) values
    (v_empty_venue,v_team,'Empty venue'),(v_protected_venue,v_team,'Protected venue'),(v_chat_venue,v_team,'Chat venue'),
    (v_implicit_venue,v_team,'Legacy venue'),(v_foreign_venue,v_foreign_team,'Foreign venue');
  insert into public.halls(id,team_id,venue_id,name) values
    (v_hall,v_team,v_empty_venue,'Empty hall'),(v_second_hall,v_team,v_empty_venue,'Other empty hall'),
    (v_draft_hall,v_team,v_protected_venue,'Draft hall'),(v_live_hall,v_team,v_protected_venue,'Published hall'),
    (v_task_hall,v_team,v_protected_venue,'Task hall'),(v_chat_hall,v_team,v_chat_venue,'Chat hall'),
    (v_alt_chat_hall,v_team,v_chat_venue,'Alternative chat hall'),(v_implicit_hall,v_team,v_implicit_venue,'Legacy hall');
  insert into private.event_map_halls(team_id,event_id,hall_id,event_day) values
    (v_team,v_event,v_hall,v_day),(v_team,v_event,v_hall,v_day+2),(v_team,v_other_event,v_hall,v_day),
    (v_team,v_event,v_second_hall,v_day+2),(v_team,v_event,v_chat_hall,v_day),(v_team,v_event,v_alt_chat_hall,v_day),
    (v_team,v_event,v_task_hall,v_day+2),(v_team,v_event,v_implicit_hall,v_day);

  set local role authenticated;
  perform pg_temp.activity_location_removal_actor(v_owner);
  perform public.attach_activity_map_venue(v_team,v_event,v_empty_venue,gen_random_uuid());
  perform public.attach_activity_map_venue(v_team,v_other_event,v_empty_venue,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_template,0,v_file,
    jsonb_build_object('venueId',v_protected_venue,'venueName','Protected venue','hallId',v_draft_hall,'hallName','Draft hall'),null,gen_random_uuid());

  perform pg_temp.activity_location_removal_actor(v_runner);
  begin
    perform public.detach_activity_map_location(v_team,v_event,'hall',v_hall,gen_random_uuid());
    raise exception 'An activity runner detached a hall.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.activity_location_removal_actor(v_manager);
  begin
    perform public.detach_activity_map_location(v_team,v_other_event,'hall',v_hall,gen_random_uuid());
    raise exception 'An activity manager detached a hall from another activity.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.detach_activity_map_location(v_team,v_event,'venue',v_foreign_venue,gen_random_uuid());
    raise exception 'An activity manager detached a foreign team venue.';
  exception when foreign_key_violation then null; end;
  v_receipt:=public.detach_activity_map_location(v_team,v_event,'hall',v_hall,v_receipt_id);
  if v_receipt->'removed' is distinct from 'true'::jsonb
    or exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) c where c.hall_id=v_hall)
    or jsonb_array_length(public.list_activity_map_venues(v_team,v_event)->'venues')<>1 then
    raise exception 'Hall detachment left some dates attached or removed the standalone parent venue.';
  end if;
  perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_day);
  if public.detach_activity_map_location(v_team,v_event,'hall',v_hall,v_receipt_id) is distinct from v_receipt
    or not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) c where c.hall_id=v_hall) then
    raise exception 'Replaying an accepted detachment removed a newer attachment.';
  end if;
  perform public.detach_activity_map_location(v_team,v_event,'venue',v_empty_venue,gen_random_uuid());
  if exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) c where c.venue_id=v_empty_venue)
    or jsonb_array_length(public.list_activity_map_venues(v_team,v_event)->'venues')<>0 then
    raise exception 'Venue detachment left an activity link or an empty hall attached.';
  end if;

  perform public.detach_activity_map_location(v_team,v_event,'hall',v_live_hall,gen_random_uuid());
  if public.list_activity_map_venues(v_team,v_event)->'venues' is distinct from '[]'::jsonb then
    raise exception 'Removing a hall that was never attached added its parent venue to the activity.';
  end if;
  perform public.detach_activity_map_location(v_team,v_event,'hall',v_implicit_hall,gen_random_uuid());
  if exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) c where c.hall_id=v_implicit_hall)
    or public.list_activity_map_venues(v_team,v_event)->'venues' is distinct from
      jsonb_build_array(jsonb_build_object('id',v_implicit_venue,'name','Legacy venue')) then
    raise exception 'Removing the last legacy hall did not keep its parent venue attached.';
  end if;
  perform public.detach_activity_map_location(v_team,v_event,'venue',v_implicit_venue,gen_random_uuid());
  if public.list_activity_map_venues(v_team,v_event)->'venues' is distinct from '[]'::jsonb then
    raise exception 'The retained legacy venue could not be explicitly detached.';
  end if;

  v_draft:=public.apply_event_map_template_for_day(v_team,v_event,v_draft_hall,v_template,1,0,gen_random_uuid(),v_day+2);
  if public.detach_activity_map_location(v_team,v_event,'venue',v_protected_venue,gen_random_uuid())->>'reason'
    is distinct from 'unpublished_draft' then raise exception 'Venue detachment did not protect a draft on another day.'; end if;
  perform public.cancel_event_map_template_for_day(v_team,v_event,v_draft_hall,(v_draft->>'draft_id')::uuid,
    (v_draft->>'configuration_revision')::integer,gen_random_uuid(),v_day+2);
  if public.detach_activity_map_location(v_team,v_event,'hall',v_draft_hall,gen_random_uuid())->'removed'
    is distinct from 'true'::jsonb then raise exception 'A cancelled draft prevented empty hall detachment.'; end if;

  v_room:=public.create_named_field_chat_venue_room(v_team,v_event,v_day,v_chat_venue,'Venue chat',v_manager);
  if public.detach_activity_map_location(v_team,v_event,'hall',v_chat_hall,gen_random_uuid())->'removed'
    is distinct from 'true'::jsonb then raise exception 'Another hall still supports the chat but detachment was blocked.'; end if;
  if public.detach_activity_map_location(v_team,v_event,'hall',v_alt_chat_hall,gen_random_uuid())->>'reason'
    is distinct from 'venue_chat' or public.detach_activity_map_location(v_team,v_event,'venue',v_chat_venue,gen_random_uuid())->>'reason'
    is distinct from 'venue_chat' then raise exception 'The last hall or its venue could be detached while chat depends on it.'; end if;

  perform pg_temp.activity_location_removal_actor(v_owner);
  v_map:=public.publish_event_map_for_day(v_team,v_event,gen_random_uuid(),v_protected_venue,v_live_hall,'Published hall','Live',
    v_file->'cells',v_file->'numbering',v_day+2);
  if public.detach_activity_map_location(v_team,v_event,'venue',v_protected_venue,gen_random_uuid())->>'reason'
    is distinct from 'published_map' then raise exception 'The venue was detached with an existing published map.'; end if;

  reset role;
  select b.id into strict v_booth from public.event_booths b where b.event_map_id=(v_map->>'id')::uuid;
  insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,
    quantity_requested,max_unit_price_minor,event_booth_id)
    values(v_request,v_team,v_event,repeat('c',64),'A-01','Fixture task',1,100,v_booth);
  insert into public.booth_tasks(team_id,event_id,source_request_id,event_booth_id,field_location_hall_id,field_location_day,field_location_code)
    values(v_team,v_event,v_request,v_booth,v_task_hall,v_day+2,'B-01');
  set local role authenticated;
  if public.detach_activity_map_location(v_team,v_event,'hall',v_task_hall,gen_random_uuid())->>'reason'
    is distinct from 'active_tasks' then raise exception 'A task location did not protect an otherwise empty hall.'; end if;
  if not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_other_event) c where c.hall_id=v_hall)
    or jsonb_array_length(public.list_activity_map_venues(v_team,v_other_event)->'venues')<>1 then
    raise exception 'Another activity lost its venue or hall.';
  end if;
  reset role;
  if not exists(select 1 from public.venues v where v.id=v_empty_venue and v.archived_at is null)
    or not exists(select 1 from public.halls h where h.id=v_hall and h.archived_at is null)
    or not exists(select 1 from private.map_drafts d where d.id=v_template and d.archived_at is null)
    or not exists(select 1 from private.map_draft_versions v where v.draft_id=(v_draft->>'draft_id')::uuid)
    or not exists(select 1 from private.field_chat_rooms r where r.id=v_room) then
    raise exception 'Activity detachment altered team assets, history, or chat.';
  end if;
end;
$$;

select 'Activity location detachment: all days, isolated scope, catalogue, draft history, replay and dependency guards passed.' as verification;
rollback;
