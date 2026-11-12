-- Remove the activity's live template associations while retaining history.
begin;

alter table private.activity_map_templates add column removed_at timestamptz;

create function private.guard_activity_map_template_pin() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='UPDATE' and to_jsonb(new)-'removed_at'=to_jsonb(old)-'removed_at' then return new; end if;
  raise exception 'Immutable row in %.',tg_table_name using errcode='55000';
end;
$$;
create or replace trigger activity_map_templates_immutable before update or delete on private.activity_map_templates
  for each row execute function private.guard_activity_map_template_pin();

create or replace function private.pin_activity_map_template_on_apply() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  insert into private.activity_map_templates as pin(team_id,event_id,template_id,template_revision,added_at)
  select new.team_id,new.event_id,source.id,new.source_template_revision,new.source_applied_at
  from private.map_drafts source where (source.team_id,source.id)=(new.team_id,new.source_template_id)
    and source.event_id is null
  on conflict (team_id,event_id,template_id,template_revision) do update set removed_at=null
    where pin.removed_at is not null;
  return new;
end;
$$;

create or replace function private.add_event_map_template(p_team_id uuid,p_event_id uuid,p_template_id uuid,p_template_revision integer)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_version private.map_draft_versions%rowtype;
begin
  if p_event_id is null or p_template_id is null or p_template_revision is null or p_template_revision<1 then
    raise exception 'Choose an activity and a saved template version.' using errcode='22023';
  end if;
  perform private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  select v.* into v_version from private.map_draft_versions v
  join private.map_drafts d on (d.team_id,d.id)=(v.team_id,v.draft_id)
  where (v.team_id,v.draft_id,v.revision)=(p_team_id,p_template_id,p_template_revision)
    and d.event_id is null and d.archived_at is null and v.hall_id is not null for key share of d;
  if not found then raise exception 'Choose an available team template version assigned to a hall.' using errcode='23503'; end if;
  insert into private.activity_map_templates as pin(team_id,event_id,template_id,template_revision)
  values(p_team_id,p_event_id,p_template_id,p_template_revision)
  on conflict (team_id,event_id,template_id,template_revision) do update set removed_at=null
    where pin.removed_at is not null;
  return private.map_draft_row(v_version);
end;
$$;

create or replace function private.list_event_map_templates(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_templates jsonb;
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'write') then
    raise exception 'Activity map templates are unavailable.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(private.map_draft_row(v) order by p.added_at desc,p.template_id,p.template_revision desc),'[]'::jsonb)
    into v_templates
  from private.activity_map_templates p
  join private.map_draft_versions v on (v.team_id,v.draft_id,v.revision)=(p.team_id,p.template_id,p.template_revision)
  join private.map_drafts d on (d.team_id,d.id)=(p.team_id,p.template_id)
  where (p.team_id,p.event_id)=(p_team_id,p_event_id) and p.removed_at is null and d.archived_at is null;
  return v_templates;
end;
$$;

create or replace function private.event_map_replacement_source(p_map public.event_maps,p_template_id uuid,p_template_revision integer)
returns private.map_draft_versions
language plpgsql stable security invoker set search_path='' as $$
declare v_source private.map_draft_versions%rowtype;
begin
  select v.* into v_source from private.activity_map_templates p join private.map_draft_versions v
    on (v.team_id,v.draft_id,v.revision)=(p.team_id,p.template_id,p.template_revision)
    join private.map_drafts d on (d.team_id,d.id)=(p.team_id,p.template_id)
    where p.removed_at is null and d.archived_at is null and (p.team_id,p.event_id,p.template_id,p.template_revision)
      =(p_map.team_id,p_map.event_id,p_template_id,p_template_revision)
      and v.hall_id=p_map.hall_id;
  if not found then raise exception 'Choose a pinned template revision for this hall.' using errcode='23503'; end if;
  return v_source;
end;
$$;

create or replace function private.can_access_map_draft_image(p_path text) returns boolean
language sql stable security definer set search_path='' as $$
  select case when p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){2}(?:template|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{64}$'
    then private.map_asset_capability(split_part(p_path,'/',2)::uuid,nullif(split_part(p_path,'/',3),'template')::uuid,'read')
      or (split_part(p_path,'/',3)='template' and exists(
        select 1 from private.map_draft_versions v join private.map_drafts d on (d.team_id,d.id)=(v.team_id,v.draft_id)
        where v.team_id=split_part(p_path,'/',2)::uuid and v.image_path=p_path and d.event_id is not null and d.archived_at is null
          and (d.source_template_id is null or exists(select 1 from private.event_map_halls c
            where (c.team_id,c.event_id,c.hall_id,c.draft_id)=(d.team_id,d.event_id,d.hall_id,d.id)
              and c.event_day is not distinct from d.event_day))
          and private.map_asset_capability(d.team_id,d.event_id,'write')
      ))
      or (split_part(p_path,'/',3)='template' and exists(
        select 1 from private.activity_map_templates p
        join private.map_draft_versions v on (v.team_id,v.draft_id,v.revision)=(p.team_id,p.template_id,p.template_revision)
        where p.team_id=split_part(p_path,'/',2)::uuid and v.image_path=p_path and p.removed_at is null
          and private.map_asset_capability(p.team_id,p.event_id,'write')
      ))
    else false end;
$$;

-- Share the exact live source selection used by listing and removal. The
-- current published replacement takes precedence over the original draft.
create function private.current_activity_map_sources(p_team_id uuid,p_event_id uuid)
returns table(event_day date,hall_id uuid,published boolean,source_template_id uuid,source_template_revision integer)
language sql stable security invoker set search_path='' as $$
  with configurations as (
    select c.event_day,c.hall_id,c.draft_id from private.event_map_halls c
      where (c.team_id,c.event_id)=(p_team_id,p_event_id)
  ), publications as (
    select m.id,m.event_day,m.hall_id,m.template_version_id from public.event_maps m
      where (m.team_id,m.event_id)=(p_team_id,p_event_id)
  )
  select coalesce(m.event_day,c.event_day),coalesce(m.hall_id,c.hall_id),m.id is not null,
    coalesce(r.source_template_id,d.source_template_id),coalesce(r.source_template_revision,d.source_template_revision)
  from configurations c full join publications m on m.hall_id=c.hall_id and m.event_day is not distinct from c.event_day
  left join private.map_drafts d on (d.team_id,d.event_id,d.id)=(p_team_id,p_event_id,c.draft_id)
  left join private.event_map_replacements r on (r.team_id,r.event_id,r.map_id,r.replacement_version_id)
    =(p_team_id,p_event_id,m.id,m.template_version_id)
  where m.id is not null or d.archived_at is null;
$$;

create or replace function private.list_applied_activity_map_templates(p_team_id uuid,p_event_id uuid)
returns table(event_day date,hall_id uuid,published boolean,template jsonb)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'read') then
    raise exception 'The applied activity templates are unavailable.' using errcode='42501';
  end if;
  return query select e.event_day,e.hall_id,e.published,private.map_draft_row(v)
  from private.current_activity_map_sources(p_team_id,p_event_id) e join private.map_draft_versions v
    on (v.team_id,v.draft_id,v.revision,v.hall_id)=(p_team_id,e.source_template_id,e.source_template_revision,e.hall_id)
  order by e.event_day,e.hall_id;
end;
$$;

create function private.remove_applied_activity_map_template(p_team_id uuid,p_event_id uuid,p_template_id uuid,
  p_expected_drafts jsonb,p_operation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid:=private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_command constant text:='remove_applied_activity_map_template';
  v_expected jsonb;
  v_drafts jsonb;
  v_payload jsonb;
  v_result jsonb;
  v_updated jsonb;
  v_now timestamptz;
begin
  if p_event_id is null or p_template_id is null or jsonb_typeof(p_expected_drafts) is distinct from 'array' then
    raise exception 'Provide the activity, template, and expected active drafts.' using errcode='22023';
  end if;
  select coalesce(jsonb_agg(item order by item->>'draftId'),'[]'::jsonb) into v_expected
    from jsonb_array_elements(p_expected_drafts) as drafts(item);
  v_payload:=jsonb_build_object('eventId',p_event_id,'templateId',p_template_id,'expectedDrafts',v_expected);
  v_result:=private.map_asset_replay(p_team_id,p_operation_id,v_user,v_command,v_payload);
  if v_result is not null then return v_result; end if;

  if exists(select 1 from private.current_activity_map_sources(p_team_id,p_event_id) s
      where s.published and s.source_template_id=p_template_id) then
    raise exception 'This template still backs a published map in the activity.' using errcode='23505';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('draftId',c.draft_id,'hallId',c.hall_id,'eventDay',c.event_day,
      'configurationRevision',c.revision) order by c.draft_id::text),'[]'::jsonb) into v_drafts
  from private.event_map_halls c join private.map_drafts d on (d.team_id,d.event_id,d.id)=(c.team_id,c.event_id,c.draft_id)
  where (c.team_id,c.event_id,d.source_template_id)=(p_team_id,p_event_id,p_template_id) and d.archived_at is null
    and not exists(select 1 from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(c.team_id,c.event_id,c.hall_id)
      and m.event_day is not distinct from c.event_day);
  if v_expected is distinct from v_drafts or exists(select 1 from jsonb_to_recordset(v_drafts) as x("configurationRevision" integer)
      where x."configurationRevision">=2147483647) then
    raise exception 'The activity map draft selection changed.' using errcode='40001';
  end if;

  v_now:=clock_timestamp();
  update private.map_drafts d set archived_at=v_now
  from jsonb_to_recordset(v_drafts) as x("draftId" uuid)
  where (d.team_id,d.event_id,d.id)=(p_team_id,p_event_id,x."draftId");
  update private.event_map_halls c set draft_id=null,revision=c.revision+1,updated_at=v_now,updated_by=v_user
  from jsonb_to_recordset(v_drafts) as x("draftId" uuid)
  where (c.team_id,c.event_id,c.draft_id)=(p_team_id,p_event_id,x."draftId");
  update private.activity_map_templates p set removed_at=v_now
    where (p.team_id,p.event_id,p.template_id)=(p_team_id,p_event_id,p_template_id) and p.removed_at is null;

  select coalesce(jsonb_agg(private.event_map_configuration_row(c) order by c.event_day,c.hall_id),'[]'::jsonb) into v_updated
  from private.event_map_halls c join jsonb_to_recordset(v_drafts) as x("hallId" uuid,"eventDay" date)
    on c.hall_id=x."hallId" and c.event_day is not distinct from x."eventDay"
  where (c.team_id,c.event_id)=(p_team_id,p_event_id);
  v_result:=jsonb_build_object('templateId',p_template_id,'configurations',v_updated);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,v_user,v_command,p_event_id,v_payload,v_result);
  return v_result;
end;
$$;

create function public.remove_applied_activity_map_template(p_team_id uuid,p_event_id uuid,p_template_id uuid,
  p_expected_drafts jsonb,p_operation_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.remove_applied_activity_map_template(p_team_id,p_event_id,p_template_id,p_expected_drafts,p_operation_id);
$$;

revoke all on function private.guard_activity_map_template_pin(),private.current_activity_map_sources(uuid,uuid),
  private.remove_applied_activity_map_template(uuid,uuid,uuid,jsonb,uuid),
  public.remove_applied_activity_map_template(uuid,uuid,uuid,jsonb,uuid) from public,anon,authenticated,service_role;
grant execute on function private.remove_applied_activity_map_template(uuid,uuid,uuid,jsonb,uuid),
  public.remove_applied_activity_map_template(uuid,uuid,uuid,jsonb,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
