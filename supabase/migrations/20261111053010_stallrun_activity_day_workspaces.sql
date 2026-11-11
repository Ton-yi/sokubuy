begin;

-- Create the activity and its first calendar as one retryable command.
-- Requires the existing creation RPCs and the event-days migration.

create table private.activity_initial_days (
  event_id uuid primary key references public.events(id),
  days date[] not null check (cardinality(days) between 1 and 366)
);
alter table private.activity_initial_days enable row level security;
revoke all on table private.activity_initial_days from public,anon,authenticated;
create trigger activity_initial_days_immutable before update or delete on private.activity_initial_days
  for each row execute function private.reject_mutation();

create function private.create_activity_with_days(
  p_create_team boolean,p_operation_id uuid,p_team_id uuid,p_team_name text,p_event_name text,p_display_name text,p_days date[]
) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_days date[];
  v_created jsonb;
  v_team_id uuid;
  v_event_id uuid;
  v_initial_days date[];
begin
  if p_days is null or array_ndims(p_days) is distinct from 1 or cardinality(p_days) not between 1 and 366
    or exists(select 1 from unnest(p_days) as d(day) where d.day is null or d.day not between date '0001-01-01' and date '9999-12-31') then
    raise exception 'Provide at least one valid activity date.' using errcode='22023';
  end if;
  select array_agg(distinct d.day order by d.day) into v_days from unnest(p_days) as d(day);
  if v_days is distinct from p_days then
    raise exception 'Activity dates must be unique and in chronological order.' using errcode='22023';
  end if;

  -- These functions own the account checks and creation receipt locks. In
  -- particular, a replay must still be authorized after membership changes.
  if p_create_team then
    v_created:=private.bootstrap_team_and_event(p_operation_id,p_team_name,p_event_name,p_display_name);
  else
    v_created:=private.create_team_event(p_operation_id,p_team_id,p_event_name);
  end if;
  v_team_id:=(v_created->>'teamId')::uuid;
  v_event_id:=(v_created->>'eventId')::uuid;

  if (v_created->>'duplicate')::boolean then
    select d.days into v_initial_days from private.activity_initial_days d where d.event_id=v_event_id;
    if v_initial_days is distinct from v_days then
      raise exception 'The operation ID was already used with different activity dates.' using errcode='22023';
    end if;
    return v_created;
  end if;

  perform private.set_event_days(v_team_id,v_event_id,v_days,0);
  insert into private.activity_initial_days(event_id,days) values(v_event_id,v_days);
  return v_created;
end;
$$;

create function public.create_team_and_event_with_days(
  p_operation_id uuid,p_team_name text,p_event_name text,p_display_name text,p_days date[]
) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.create_activity_with_days(true,p_operation_id,null,p_team_name,p_event_name,p_display_name,p_days);
$$;

create function public.create_team_event_with_days(p_operation_id uuid,p_team_id uuid,p_event_name text,p_days date[])
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.create_activity_with_days(false,p_operation_id,p_team_id,null,p_event_name,null,p_days);
$$;

revoke all on function private.create_activity_with_days(boolean,uuid,uuid,text,text,text,date[]),
  public.create_team_and_event_with_days(uuid,text,text,text,date[]),public.create_team_event_with_days(uuid,uuid,text,date[])
  from public,anon,authenticated;
grant execute on function private.create_activity_with_days(boolean,uuid,uuid,text,text,text,date[]),
  public.create_team_and_event_with_days(uuid,text,text,text,date[]),public.create_team_event_with_days(uuid,uuid,text,date[])
  to authenticated;

notify pgrst,'reload schema';

-- Pin immutable team template revisions at activity scope, above activity days.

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

-- Translate each import day number into the activity's chronological calendar day.

alter function private.demand_import_plan(uuid,uuid,jsonb,jsonb) rename to demand_import_plan_by_date;

create function private.demand_import_plan(p_team uuid,p_event uuid,p_document jsonb,p_overrides jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  v_dates date[];
  v_count integer;
  v_booth jsonb;
  v_booths jsonb:='[]';
  v_number numeric;
  v_date date;
  v_plan jsonb;
  v_rows jsonb;
begin
  if jsonb_typeof(p_document) is distinct from 'object' or octet_length(p_document::text)>524288
    or jsonb_typeof(p_document->'booths') is distinct from 'array' then
    return private.demand_import_plan_by_date(p_team,p_event,p_document,p_overrides);
  end if;
  if jsonb_array_length(p_document->'booths') not between 1 and 200 then
    return private.demand_import_plan_by_date(p_team,p_event,p_document,p_overrides);
  end if;

  select coalesce(array_agg(d.day order by d.day),'{}') into v_dates
  from public.event_days d where (d.team_id,d.event_id)=(p_team,p_event);
  v_count:=cardinality(v_dates);

  for v_booth in select value from jsonb_array_elements(p_document->'booths') loop
    if jsonb_typeof(v_booth) is distinct from 'object' then
      raise exception 'Each booth must be an object.' using errcode='22023';
    end if;
    v_date:=null;
    if v_booth ? 'day' then
      if v_booth ? 'eventDay' or jsonb_typeof(v_booth->'day') is distinct from 'number' then
        raise exception 'Provide a booth day number or a legacy activity date.' using errcode='22023';
      end if;
      v_number:=(v_booth->>'day')::numeric;
      if v_number<>trunc(v_number) or v_number not between 1 and greatest(1,v_count) then
        raise exception 'The booth day number does not match an activity day.' using errcode='22023';
      end if;
      v_date:=v_dates[v_number::integer];
    elsif not v_booth ? 'eventDay' then
      if v_count>1 then
        raise exception 'Each booth in a multi-day activity requires a day number.' using errcode='22023';
      end if;
      v_date:=v_dates[1];
    end if;
    v_booths:=v_booths||jsonb_build_array((v_booth-'day')||
      case when v_date is null then '{}'::jsonb else jsonb_build_object('eventDay',v_date) end);
  end loop;

  -- Reusing the dated matcher keeps the stored request identity and deduplication
  -- tied to the published booth, including when an older file is imported again.
  v_plan:=private.demand_import_plan_by_date(p_team,p_event,jsonb_set(p_document,'{booths}',v_booths),p_overrides);
  select jsonb_agg(r.value||jsonb_build_object('day',
    case when v_count=0 then 1 else array_position(v_dates,(r.value->>'eventDay')::date) end) order by r.position)
    into v_rows from jsonb_array_elements(v_plan->'rows') with ordinality r(value,position);
  return jsonb_set(v_plan,'{rows}',v_rows);
end;
$$;

revoke all on function private.demand_import_plan(uuid,uuid,jsonb,jsonb),private.demand_import_plan_by_date(uuid,uuid,jsonb,jsonb)
  from public,anon,authenticated;

notify pgrst,'reload schema';

commit;
