-- Apply a saved map to a hall and day as one live activity snapshot.
begin;

-- A directly applied template keeps its exact source without a second draft.
-- Legacy activity drafts and their historical association remain intact.
alter table private.event_map_halls
  add column applied_template_id uuid,
  add column applied_template_revision integer,
  add column applied_template_at timestamptz,
  add constraint event_map_halls_applied_template_version_fkey
    foreign key(team_id,applied_template_id,applied_template_revision)
    references private.map_draft_versions(team_id,draft_id,revision),
  add constraint event_map_halls_applied_template_complete check(
    (applied_template_id is null and applied_template_revision is null and applied_template_at is null)
    or (applied_template_id is not null and applied_template_revision is not null and applied_template_at is not null and draft_id is null));
create index event_map_halls_applied_template_version on private.event_map_halls(team_id,applied_template_id,applied_template_revision)
  where applied_template_id is not null;

create or replace function private.event_map_configuration_row(p_configuration private.event_map_halls) returns jsonb
language sql stable strict security invoker set search_path='' as $$
  select jsonb_build_object('team_id',c.team_id,'event_id',c.event_id,'venue_id',venue.id,'venue_name',venue.name,
    'hall_id',h.id,'hall_name',h.name,'event_day',c.event_day,'configuration_revision',c.revision,
    'draft_id',case when published.id is null then d.id end,
    'draft_revision',case when published.id is null then v.revision end,
    'draft_name',case when published.id is null then v.file->>'name' end,
    'source_template_id',source.draft_id,'source_template_revision',source.revision,'source_template_name',source.file->>'name',
    'source_applied_at',coalesce(r.replaced_at,c.applied_template_at,d.source_applied_at),
    'published_map_id',published.id,'updated_at',c.updated_at,'updated_by',c.updated_by,
    'draft',case when published.id is null and v.draft_id is not null then private.map_draft_row(v) end)
  from private.event_map_halls c join public.halls h on (h.team_id,h.id)=(c.team_id,c.hall_id)
  join public.venues venue on (venue.team_id,venue.id)=(h.team_id,h.venue_id)
  left join private.map_drafts d on (d.team_id,d.event_id,d.id)=(c.team_id,c.event_id,c.draft_id)
  left join private.map_draft_versions v on (v.team_id,v.draft_id,v.revision)=(d.team_id,d.id,d.revision)
  left join public.event_maps published on (published.team_id,published.event_id,published.hall_id)=(c.team_id,c.event_id,c.hall_id)
    and published.event_day is not distinct from c.event_day
  left join private.event_map_replacements r on (r.team_id,r.event_id,r.map_id,r.replacement_version_id)
    =(c.team_id,c.event_id,published.id,published.template_version_id)
  left join private.map_draft_versions source on (source.team_id,source.draft_id,source.revision)
    =(c.team_id,coalesce(r.source_template_id,c.applied_template_id,d.source_template_id),
      coalesce(r.source_template_revision,c.applied_template_revision,d.source_template_revision))
  where (c.team_id,c.event_id,c.hall_id)=(p_configuration.team_id,p_configuration.event_id,p_configuration.hall_id)
    and c.event_day is not distinct from p_configuration.event_day;
$$;

create or replace function private.current_activity_map_sources(p_team_id uuid,p_event_id uuid)
returns table(event_day date,hall_id uuid,published boolean,source_template_id uuid,source_template_revision integer)
language sql stable security invoker set search_path='' as $$
  with configurations as (
    select c.event_day,c.hall_id,c.draft_id,c.applied_template_id,c.applied_template_revision from private.event_map_halls c
      where (c.team_id,c.event_id)=(p_team_id,p_event_id)
  ), publications as (
    select m.id,m.event_day,m.hall_id,m.template_version_id from public.event_maps m
      where (m.team_id,m.event_id)=(p_team_id,p_event_id)
  )
  select coalesce(m.event_day,c.event_day),coalesce(m.hall_id,c.hall_id),m.id is not null,
    coalesce(r.source_template_id,c.applied_template_id,d.source_template_id),
    coalesce(r.source_template_revision,c.applied_template_revision,d.source_template_revision)
  from configurations c full join publications m on m.hall_id=c.hall_id and m.event_day is not distinct from c.event_day
  left join private.map_drafts d on (d.team_id,d.event_id,d.id)=(p_team_id,p_event_id,c.draft_id)
  left join private.event_map_replacements r on (r.team_id,r.event_id,r.map_id,r.replacement_version_id)
    =(p_team_id,p_event_id,m.id,m.template_version_id)
  where m.id is not null or d.archived_at is null;
$$;

-- Use the event map's existing RLS policy, including its day-specific access.
-- Only the exact immutable object referenced by a readable live map is shared.
create index event_maps_applied_background_path on public.event_maps ((template_snapshot #>> '{background,path}'))
  where template_snapshot #>> '{background,bucket}'='stallrun-map-drafts';
create policy stallrun_applied_map_background_read on storage.objects for select to authenticated
  using (bucket_id='stallrun-map-drafts' and archived_at is null and not coalesce(is_delete_marker,false)
    and exists(select 1 from public.event_maps m
      where m.template_snapshot #>> '{background,bucket}'='stallrun-map-drafts'
        and m.template_snapshot #>> '{background,path}'=storage.objects.name));

create function private.apply_activity_map_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_source_id uuid,
  p_source_revision integer,p_expected_configuration_revision integer,p_operation_id uuid,p_event_day date) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_command constant text:='apply_activity_map';
  v_payload jsonb:=jsonb_build_object('eventId',p_event_id,'hallId',p_hall_id,'sourceId',p_source_id,
    'sourceRevision',p_source_revision,'expectedConfigurationRevision',p_expected_configuration_revision,'eventDay',p_event_day);
  v_actor uuid;
  v_day date;
  v_hall public.halls%rowtype;
  v_configuration private.event_map_halls%rowtype;
  v_source_draft private.map_drafts%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_name text;
  v_cells jsonb;
  v_rules jsonb;
  v_groups jsonb;
  v_background jsonb;
  v_units jsonb;
  v_content_hash text;
  v_template_id uuid;
  v_version_id uuid;
  v_map_id uuid;
  v_revision bigint;
  v_result jsonb;
  v_now timestamptz:=clock_timestamp();
begin
  if p_team_id is null or p_event_id is null or p_hall_id is null or p_source_id is null
    or p_source_revision is null or p_source_revision<1
    or p_expected_configuration_revision is null or p_expected_configuration_revision<0 then
    raise exception 'Choose a saved map revision and the current activity hall configuration.' using errcode='22023';
  end if;
  v_actor:=private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_result:=private.map_asset_replay(p_team_id,p_operation_id,v_actor,v_command,v_payload);
  if v_result is not null then return v_result; end if;
  if not exists(select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id)
    and e.status in ('draft','prepared','active')) then
    raise exception 'The activity no longer accepts maps.' using errcode='42501';
  end if;

  v_day:=private.event_effective_day(p_team_id,p_event_id,p_event_day);
  if v_day is distinct from p_event_day then
    raise exception 'The activity day was updated elsewhere.' using errcode='40001';
  end if;
  select h.* into v_hall from public.halls h join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    where (h.team_id,h.id)=(p_team_id,p_hall_id) and h.archived_at is null and v.archived_at is null
    for share of v,h;
  if not found then raise exception 'The cloud venue or hall is unavailable.' using errcode='23503'; end if;
  select * into v_configuration from private.event_map_halls c
    where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id) and c.event_day is not distinct from v_day
    for update;
  if coalesce(v_configuration.revision,0)<>p_expected_configuration_revision or v_configuration.revision>=2147483647 then
    raise exception 'The activity hall configuration was updated elsewhere.' using errcode='40001';
  end if;
  if exists(select 1 from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,p_hall_id)
    and m.event_day is not distinct from v_day) then
    raise exception 'The hall already has an applied map for this day.' using errcode='23505';
  end if;

  select * into v_source_draft from private.map_drafts d where (d.team_id,d.id)=(p_team_id,p_source_id)
    and (d.event_id is null or d.event_id=p_event_id) and d.archived_at is null for share;
  if not found then raise exception 'The saved map is unavailable.' using errcode='23503'; end if;
  if v_source_draft.event_id is not null and (v_source_draft.event_day is distinct from v_day
    or v_source_draft.hall_id is distinct from p_hall_id or v_configuration.draft_id is distinct from p_source_id
    or v_source_draft.revision<>p_source_revision) then
    raise exception 'The selected activity draft or its revision changed.' using errcode='40001';
  end if;
  select * into v_source from private.map_draft_versions v
    where (v.team_id,v.draft_id,v.revision)=(p_team_id,p_source_id,p_source_revision);
  if not found then raise exception 'The saved map revision is unavailable.' using errcode='23503'; end if;
  if v_source.hall_id is distinct from p_hall_id or (v_source.location->>'venueId')::uuid is distinct from v_hall.venue_id then
    raise exception 'Choose a map revision assigned to this hall.' using errcode='22023';
  end if;

  v_name:=regexp_replace(v_source.file->>'name','^[[:space:]]+|[[:space:]]+$','','g');
  v_cells:=v_source.file->'cells';
  v_rules:=v_source.file->'numbering';
  v_groups:=coalesce(v_source.file->'groups','[]'::jsonb);
  v_background:=coalesce(v_source.file->'background','{}'::jsonb);
  v_units:=private.derive_event_map_units(v_cells,v_rules);
  perform private.validate_event_map_groups(v_cells,v_groups);
  if v_source.image_hash is not null then
    if v_background='{}'::jsonb or not private.map_asset_image_matches(v_source.image_path,p_team_id,v_source_draft.event_id,v_source.image_hash)
      or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-map-drafts' and o.name=v_source.image_path
        and o.archived_at is null and not coalesce(o.is_delete_marker,false)
        and o.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
        and case when jsonb_typeof(o.metadata->'size')='number'
          then (o.metadata->>'size')::numeric between 1 and 8388608 else false end) then
      raise exception 'The saved map background is unavailable.' using errcode='23503';
    end if;
    v_background:=v_background||jsonb_build_object('bucket','stallrun-map-drafts','path',v_source.image_path);
  end if;

  if p_expected_configuration_revision=0 then
    insert into private.event_map_halls(team_id,event_id,hall_id,event_day,updated_by)
      values(p_team_id,p_event_id,p_hall_id,v_day,v_actor);
  end if;
  if v_source_draft.event_id is null then
    insert into private.activity_map_templates as pin(team_id,event_id,template_id,template_revision,added_at)
      values(p_team_id,p_event_id,p_source_id,p_source_revision,v_now)
      on conflict (team_id,event_id,template_id,template_revision) do update set removed_at=null where pin.removed_at is not null;
  end if;
  update private.event_map_halls c set
    draft_id=case when v_source_draft.event_id is not null then p_source_id end,
    applied_template_id=case when v_source_draft.event_id is null then p_source_id end,
    applied_template_revision=case when v_source_draft.event_id is null then p_source_revision end,
    applied_template_at=case when v_source_draft.event_id is null then v_now end,
    revision=c.revision+1,updated_at=v_now,updated_by=v_actor
    where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id) and c.event_day is not distinct from v_day
    returning * into strict v_configuration;

  v_content_hash:=encode(sha256(convert_to((jsonb_build_object('schemaVersion',1,'cells',v_cells,
    'units',v_units,'rules',v_rules,'background',v_background)
    || case when v_groups='[]'::jsonb then '{}'::jsonb else jsonb_build_object('groups',v_groups) end)::text,'UTF8')),'hex');
  insert into public.map_templates(team_id,hall_id,name,event_id) values(p_team_id,p_hall_id,v_name,p_event_id)
    returning id into v_template_id;
  insert into public.template_versions(team_id,template_id,version,status,cells,units,rules,background,groups,content_hash,published_at)
    values(p_team_id,v_template_id,1,'published',v_cells,v_units,v_rules,v_background,v_groups,v_content_hash,v_now)
    returning id into v_version_id;
  insert into public.event_maps(team_id,event_id,hall_id,event_day,template_version_id,name)
    values(p_team_id,p_event_id,p_hall_id,v_day,v_version_id,v_name) returning id into v_map_id;
  insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
    select p_team_id,p_event_id,v_map_id,u->>'cellId',u->>'suffix',u->>'code',u->'hitArea'
    from jsonb_array_elements(v_units) u;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command,
      jsonb_build_array(jsonb_build_object('entity','event_map','entityId',v_map_id,'action','upsert')))
    returning revision into v_revision;
  v_result:=private.event_map_configuration_row(v_configuration)||jsonb_build_object('booth_count',jsonb_array_length(v_units),
    'map_revision',v_revision::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command,encode(sha256(convert_to(v_payload::text,'UTF8')),'hex'),
      'accepted',v_revision,v_result);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,v_actor,v_command,p_event_id,v_payload,v_result);
  return v_result;
end;
$$;

create function public.apply_activity_map_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_source_id uuid,
  p_source_revision integer,p_expected_configuration_revision integer,p_operation_id uuid,p_event_day date) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.apply_activity_map_for_day(p_team_id,p_event_id,p_hall_id,p_source_id,p_source_revision,
    p_expected_configuration_revision,p_operation_id,p_event_day);
$$;
revoke all on function private.apply_activity_map_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date),
  public.apply_activity_map_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date) from public,anon,authenticated,service_role;
grant execute on function private.apply_activity_map_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date),
  public.apply_activity_map_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date) to authenticated;

-- Retire both legacy write entry points. Immutable historical rows remain readable.
drop function public.apply_event_map_template(uuid,uuid,uuid,uuid,integer,integer,uuid);
drop function public.apply_event_map_template_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date);
drop function public.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb);
drop function public.publish_event_map_for_day(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,date,jsonb,jsonb);
drop function public.reserve_map_draft_publication(uuid,uuid,uuid,integer);
drop function private.apply_event_map_template(uuid,uuid,uuid,uuid,integer,integer,uuid);
drop function private.apply_event_map_template_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date);
drop function private.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb);
drop function private.publish_event_map_for_day(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb,date);
drop function private.reserve_map_draft_publication(uuid,uuid,uuid,integer);
drop trigger activity_map_publication_current_draft on public.operation_receipts;
drop function private.guard_current_activity_map_publication();

notify pgrst,'reload schema';
commit;
