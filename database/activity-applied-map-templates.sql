-- Resolve the exact team revision backing each current activity-day map.
begin;

create function private.list_applied_activity_map_templates(p_team_id uuid,p_event_id uuid)
returns table(event_day date,hall_id uuid,published boolean,template jsonb)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'read') then
    raise exception 'The applied activity templates are unavailable.' using errcode='42501';
  end if;

  return query with configurations as (
    select c.event_day,c.hall_id,c.draft_id from private.event_map_halls c
      where (c.team_id,c.event_id)=(p_team_id,p_event_id)
  ), publications as (
    select m.id,m.event_day,m.hall_id,m.template_version_id from public.event_maps m
      where (m.team_id,m.event_id)=(p_team_id,p_event_id)
  ), effective as (
    select coalesce(m.event_day,c.event_day) as event_day,coalesce(m.hall_id,c.hall_id) as hall_id,
      m.id is not null as published,coalesce(r.source_template_id,d.source_template_id) as source_template_id,
      coalesce(r.source_template_revision,d.source_template_revision) as source_template_revision
    from configurations c full join publications m on m.hall_id=c.hall_id and m.event_day is not distinct from c.event_day
    left join private.map_drafts d on (d.team_id,d.event_id,d.id)=(p_team_id,p_event_id,c.draft_id)
    left join private.event_map_replacements r on (r.team_id,r.event_id,r.map_id,r.replacement_version_id)
      =(p_team_id,p_event_id,m.id,m.template_version_id)
    where m.id is not null or d.archived_at is null
  )
  select e.event_day,e.hall_id,e.published,private.map_draft_row(v)
  from effective e join private.map_draft_versions v
    on (v.team_id,v.draft_id,v.revision,v.hall_id)=(p_team_id,e.source_template_id,e.source_template_revision,e.hall_id)
  order by e.event_day,e.hall_id;
end;
$$;

create function public.list_applied_activity_map_templates(p_team_id uuid,p_event_id uuid)
returns table(event_day date,hall_id uuid,published boolean,template jsonb)
language sql stable security invoker set search_path='' as $$
  select * from private.list_applied_activity_map_templates(p_team_id,p_event_id);
$$;

revoke all on function private.list_applied_activity_map_templates(uuid,uuid),
  public.list_applied_activity_map_templates(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.list_applied_activity_map_templates(uuid,uuid),
  public.list_applied_activity_map_templates(uuid,uuid) to authenticated;

commit;
