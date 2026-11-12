-- Detach a template-derived activity draft without changing the activity hall.
-- Apply after the map catalogue archive migration adds map_drafts.archived_at.
begin;

create function private.cancel_event_map_template_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_draft_id uuid,
  p_expected_configuration_revision integer,p_operation_id uuid,p_event_day date) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_command constant text := 'cancel_event_map_template';
  v_payload jsonb := jsonb_build_object('eventId',p_event_id,'hallId',p_hall_id,'draftId',p_draft_id,
    'expectedConfigurationRevision',p_expected_configuration_revision,'eventDay',p_event_day);
  v_day date;
  v_configuration private.event_map_halls%rowtype;
  v_result jsonb;
  v_now timestamptz;
begin
  if p_event_id is null or p_hall_id is null or p_draft_id is null
    or p_expected_configuration_revision is null or p_expected_configuration_revision<1 then
    raise exception 'Provide the selected activity draft and hall configuration revision.' using errcode='22023';
  end if;
  v_result := private.map_asset_replay(p_team_id,p_operation_id,v_user,v_command,v_payload);
  if v_result is not null then return v_result; end if;

  v_day := private.event_effective_day(p_team_id,p_event_id,p_event_day);
  if v_day is distinct from p_event_day then
    raise exception 'The activity day was updated elsewhere.' using errcode='40001';
  end if;
  select * into v_configuration from private.event_map_halls c
    where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id)
      and c.event_day is not distinct from v_day
    for update;
  if not found or v_configuration.revision<>p_expected_configuration_revision
    or v_configuration.revision>=2147483647 or v_configuration.draft_id is distinct from p_draft_id then
    raise exception 'The activity hall configuration was updated elsewhere.' using errcode='40001';
  end if;
  if exists(select 1 from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,p_hall_id)
    and m.event_day is not distinct from v_day) then
    raise exception 'A published activity map cannot be detached.' using errcode='23505';
  end if;

  v_now := clock_timestamp();
  update private.map_drafts d set archived_at=v_now
    where (d.team_id,d.event_id,d.hall_id,d.id)=(p_team_id,p_event_id,p_hall_id,p_draft_id)
      and d.event_day is not distinct from v_day and d.archived_at is null and d.source_template_id is not null;
  if not found then
    raise exception 'Choose the currently applied template draft.' using errcode='22023';
  end if;
  update private.event_map_halls c set draft_id=null,revision=c.revision+1,updated_at=v_now,updated_by=v_user
    where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id)
      and c.event_day is not distinct from v_day returning * into v_configuration;
  v_result := private.event_map_configuration_row(v_configuration);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,v_user,v_command,p_event_id,v_payload,v_result);
  return v_result;
end;
$$;

create function public.cancel_event_map_template_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_draft_id uuid,
  p_expected_configuration_revision integer,p_operation_id uuid,p_event_day date) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.cancel_event_map_template_for_day(p_team_id,p_event_id,p_hall_id,p_draft_id,
    p_expected_configuration_revision,p_operation_id,p_event_day);
$$;

-- The publisher inserts the receipt under the same activity lock as cancel.
-- Rejecting it rolls back the map, booths, and change log together. Existing
-- publication receipts return before this insert, so accepted retries stay valid.
create function private.guard_current_activity_map_publication() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if exists(select 1 from private.map_draft_publications r join private.map_drafts d
      on (d.team_id,d.id)=(r.team_id,r.draft_id)
    where (r.team_id,r.publication_id,r.actor_id,d.event_id)=(new.team_id,new.op_id,new.actor_id,new.event_id)
      and (d.archived_at is not null or (d.source_template_id is not null and not exists(
        select 1 from private.event_map_halls c where (c.team_id,c.event_id,c.hall_id,c.draft_id)=(d.team_id,d.event_id,d.hall_id,d.id)
          and c.event_day is not distinct from d.event_day)))) then
    raise exception 'The applied draft is no longer selected.' using errcode='40001';
  end if;
  return new;
end;
$$;

create trigger activity_map_publication_current_draft before insert on public.operation_receipts
  for each row when (new.command_type='publish_event_map') execute function private.guard_current_activity_map_publication();

revoke all on function private.guard_current_activity_map_publication(),
  private.cancel_event_map_template_for_day(uuid,uuid,uuid,uuid,integer,uuid,date),
  public.cancel_event_map_template_for_day(uuid,uuid,uuid,uuid,integer,uuid,date) from public,anon,authenticated,service_role;
grant execute on function private.cancel_event_map_template_for_day(uuid,uuid,uuid,uuid,integer,uuid,date),
  public.cancel_event_map_template_for_day(uuid,uuid,uuid,uuid,integer,uuid,date) to authenticated;

notify pgrst,'reload schema';
commit;
