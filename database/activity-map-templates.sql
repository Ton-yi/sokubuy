-- Pin immutable team template revisions at activity scope, above activity days.
begin;

create table private.activity_map_templates (
  team_id uuid not null,
  event_id uuid not null,
  template_id uuid not null,
  template_revision integer not null,
  added_at timestamptz not null default clock_timestamp(),
  primary key(team_id,event_id,template_id,template_revision),
  foreign key(team_id,event_id) references public.events(team_id,id),
  foreign key(team_id,template_id,template_revision) references private.map_draft_versions(team_id,draft_id,revision)
);
alter table private.activity_map_templates enable row level security;
revoke all on table private.activity_map_templates from public,anon,authenticated;
create index activity_map_templates_source on private.activity_map_templates(team_id,template_id,template_revision);
create trigger activity_map_templates_immutable before update or delete on private.activity_map_templates
  for each row execute function private.reject_mutation();

-- Preserve the exact revisions already used by activity maps, including older drafts.
insert into private.activity_map_templates(team_id,event_id,template_id,template_revision,added_at)
select d.team_id,d.event_id,d.source_template_id,d.source_template_revision,min(d.source_applied_at)
from private.map_drafts d
join private.map_drafts source on (source.team_id,source.id)=(d.team_id,d.source_template_id) and source.event_id is null
group by d.team_id,d.event_id,d.source_template_id,d.source_template_revision;

-- Compatibility for clients applying a team template directly. The pin and
-- per-day draft are committed together by the existing apply command.
create function private.pin_activity_map_template_on_apply() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  insert into private.activity_map_templates(team_id,event_id,template_id,template_revision,added_at)
  select new.team_id,new.event_id,source.id,new.source_template_revision,new.source_applied_at
  from private.map_drafts source where (source.team_id,source.id)=(new.team_id,new.source_template_id)
    and source.event_id is null
  on conflict do nothing;
  return new;
end;
$$;
revoke all on function private.pin_activity_map_template_on_apply() from public,anon,authenticated;
create trigger pin_activity_map_template_on_apply after insert on private.map_drafts
  for each row when (new.source_template_id is not null) execute function private.pin_activity_map_template_on_apply();

create function private.list_event_map_templates(p_team_id uuid,p_event_id uuid) returns jsonb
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
  where (p.team_id,p.event_id)=(p_team_id,p_event_id);
  return v_templates;
end;
$$;

create function private.add_event_map_template(p_team_id uuid,p_event_id uuid,p_template_id uuid,p_template_revision integer)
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
    and d.event_id is null and v.hall_id is not null;
  if not found then raise exception 'Choose an available team template version assigned to a hall.' using errcode='23503'; end if;
  insert into private.activity_map_templates(team_id,event_id,template_id,template_revision)
  values(p_team_id,p_event_id,p_template_id,p_template_revision) on conflict do nothing;
  return private.map_draft_row(v_version);
end;
$$;

create function public.list_event_map_templates(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.list_event_map_templates(p_team_id,p_event_id);
$$;
create function public.add_event_map_template(p_team_id uuid,p_event_id uuid,p_template_id uuid,p_template_revision integer)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.add_event_map_template(p_team_id,p_event_id,p_template_id,p_template_revision);
$$;
revoke all on function private.list_event_map_templates(uuid,uuid),private.add_event_map_template(uuid,uuid,uuid,integer),
  public.list_event_map_templates(uuid,uuid),public.add_event_map_template(uuid,uuid,uuid,integer) from public,anon,authenticated;
grant execute on function private.list_event_map_templates(uuid,uuid),private.add_event_map_template(uuid,uuid,uuid,integer),
  public.list_event_map_templates(uuid,uuid),public.add_event_map_template(uuid,uuid,uuid,integer) to authenticated;

-- A scoped activity manager can preview a pinned background before using it on
-- a day. Authorization follows the exact version's path and this activity.
create or replace function private.can_access_map_draft_image(p_path text) returns boolean
language sql stable security definer set search_path='' as $$
  select case when p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){2}(?:template|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{64}$'
    then private.map_asset_capability(split_part(p_path,'/',2)::uuid,nullif(split_part(p_path,'/',3),'template')::uuid,'read')
      or (split_part(p_path,'/',3)='template' and exists(
        select 1 from private.map_draft_versions v join private.map_drafts d on (d.team_id,d.id)=(v.team_id,v.draft_id)
        where v.team_id=split_part(p_path,'/',2)::uuid and v.image_path=p_path and d.event_id is not null
          and private.map_asset_capability(d.team_id,d.event_id,'write')
      ))
      or (split_part(p_path,'/',3)='template' and exists(
        select 1 from private.activity_map_templates p
        join private.map_draft_versions v on (v.team_id,v.draft_id,v.revision)=(p.team_id,p.template_id,p.template_revision)
        where p.team_id=split_part(p_path,'/',2)::uuid and v.image_path=p_path
          and private.map_asset_capability(p.team_id,p.event_id,'write')
      ))
    else false end;
$$;

notify pgrst,'reload schema';
commit;
