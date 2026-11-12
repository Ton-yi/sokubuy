-- Attach a previously unconfigured activity hall when applying its saved team template.
begin;

create or replace function private.apply_event_map_template_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_template_id uuid,
  p_template_revision integer,p_expected_configuration_revision integer,p_operation_id uuid,p_event_day date) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_payload jsonb := jsonb_build_object('eventId',p_event_id,'hallId',p_hall_id,'templateId',p_template_id,
    'templateRevision',p_template_revision,'expectedConfigurationRevision',p_expected_configuration_revision)
    || case when p_event_day is null then '{}'::jsonb else jsonb_build_object('eventDay',p_event_day) end;
  v_day date;
  v_result jsonb;v_configuration private.event_map_halls%rowtype;v_source private.map_draft_versions%rowtype;
  v_hall public.halls%rowtype;v_location jsonb;v_draft uuid;v_now timestamptz := clock_timestamp();
begin
  if p_event_id is null or p_hall_id is null or p_template_id is null or p_template_revision is null or p_template_revision<1
    or p_expected_configuration_revision is null or p_expected_configuration_revision<0 then
    raise exception 'Choose a saved template version and the current activity hall configuration.' using errcode='22023'; end if;
  v_result := private.map_asset_replay(p_team_id,p_operation_id,v_user,'apply_event_map_template',v_payload);
  if v_result is not null then return v_result; end if;
  v_day := private.event_effective_day(p_team_id,p_event_id,p_event_day);
  select * into v_configuration from private.event_map_halls c where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id)
    and c.event_day is not distinct from v_day for update;
  -- The event write lock serializes hall attachment, apply and publication.
  -- Revision zero represents the absence of a configuration.
  if not found and p_expected_configuration_revision<>0 then
    raise exception 'Add this hall to the activity first.' using errcode='23503'; end if;
  if coalesce(v_configuration.revision,0)<>p_expected_configuration_revision or v_configuration.revision>=2147483647 then
    raise exception 'The activity hall configuration was updated elsewhere.' using errcode='40001'; end if;
  if exists(select 1 from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,p_hall_id)
    and m.event_day is not distinct from v_day) then
    raise exception 'A published activity map cannot be replaced.' using errcode='23505'; end if;
  select v.* into v_source from private.map_drafts d join private.map_draft_versions v
    on (v.team_id,v.draft_id)=(d.team_id,d.id)
    where d.team_id=p_team_id and d.id=p_template_id and d.event_id is null and v.revision=p_template_revision;
  if not found then raise exception 'The team template version is unavailable.' using errcode='23503'; end if;
  if v_source.hall_id is distinct from p_hall_id then
    raise exception 'Choose a team template version assigned to this cloud hall.' using errcode='22023'; end if;
  select * into v_hall from public.halls h where h.team_id=p_team_id and h.id=p_hall_id
    and h.venue_id=(v_source.location->>'venueId')::uuid for key share;
  if not found then raise exception 'The cloud hall is unavailable.' using errcode='23503'; end if;
  select jsonb_build_object('venueId',venue.id,'venueName',venue.name,'hallId',v_hall.id,'hallName',v_hall.name)
    into v_location from public.venues venue where venue.team_id=p_team_id and venue.id=v_hall.venue_id;
  if v_source.image_hash is not null and (not private.map_asset_image_matches(v_source.image_path,p_team_id,null,v_source.image_hash)
    or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-map-drafts' and o.name=v_source.image_path
      and o.archived_at is null and not coalesce(o.is_delete_marker,false))) then
    raise exception 'The source template image is unavailable.' using errcode='23503'; end if;
  perform private.validate_map_draft_file(v_source.file,v_location);
  if p_expected_configuration_revision=0 then
    insert into private.event_map_halls(team_id,event_id,hall_id,event_day,updated_by)
      values(p_team_id,p_event_id,p_hall_id,v_day,v_user)
      on conflict on constraint event_map_halls_hall_day_key do nothing;
    if not found then
      raise exception 'The activity hall configuration was updated elsewhere.' using errcode='40001'; end if;
  end if;
  v_draft := gen_random_uuid();
  insert into private.map_drafts(owner_id,team_id,id,event_id,event_day,revision,created_at,hall_id,source_template_id,source_template_revision,source_applied_at)
    values(v_user,p_team_id,v_draft,p_event_id,v_day,1,v_now,p_hall_id,p_template_id,p_template_revision,v_now);
  insert into private.map_draft_versions(owner_id,team_id,draft_id,revision,operation_id,file,location,image_hash,image_path,saved_by,saved_at,hall_id)
    values(v_user,p_team_id,v_draft,1,p_operation_id,v_source.file,v_location,v_source.image_hash,v_source.image_path,v_user,v_now,p_hall_id);
  update private.event_map_halls c set draft_id=v_draft,revision=c.revision+1,updated_at=v_now,updated_by=v_user
    where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id) and c.event_day is not distinct from v_day returning * into v_configuration;
  v_result := private.event_map_configuration_row(v_configuration);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,v_user,'apply_event_map_template',p_event_id,v_payload,v_result);
  return v_result;
end;
$$;

commit;
