-- Create an activity, its selected members and schedule, and its initial hall
-- configurations in one operation. Older creation commands remain callable.
begin;

create table private.activity_initial_hall_plans (
  event_id uuid primary key references public.events(id),
  plan jsonb not null check (jsonb_typeof(plan)='object')
);
alter table private.activity_initial_hall_plans enable row level security;
revoke all on table private.activity_initial_hall_plans from public,anon,authenticated,service_role;
create trigger activity_initial_hall_plans_immutable before update or delete on private.activity_initial_hall_plans
  for each row execute function private.reject_mutation();

create function private.complete_initial_activity_hall_plan(
  p_created jsonb,p_days date[],p_day_halls jsonb,p_new_venues jsonb,p_new_halls jsonb
) returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
  v_team uuid:=(p_created->>'teamId')::uuid;
  v_event uuid:=(p_created->>'eventId')::uuid;
  v_day_halls jsonb;
  v_new_venues jsonb;
  v_new_halls jsonb;
  v_plan jsonb;
  v_previous jsonb;
  v_row record;
begin
  if jsonb_typeof(p_day_halls) is distinct from 'array'
    or jsonb_typeof(p_new_venues) is distinct from 'array'
    or jsonb_typeof(p_new_halls) is distinct from 'array'
    or pg_column_size(p_day_halls)+pg_column_size(p_new_venues)+pg_column_size(p_new_halls)>1048576 then
    raise exception 'Provide a valid initial activity hall plan.' using errcode='22023';
  end if;

  if exists(select 1 from jsonb_array_elements(p_day_halls) d(item) where case
      when jsonb_typeof(d.item)='object' then (d.item-'day'-'hallIds')<>'{}'::jsonb
        or jsonb_typeof(d.item->'day') is distinct from 'string'
        or jsonb_typeof(d.item->'hallIds') is distinct from 'array'
      else true end)
    or exists(select 1 from jsonb_array_elements(p_new_venues) v(item) where case
      when jsonb_typeof(v.item)='object' then (v.item-'id'-'name')<>'{}'::jsonb
        or jsonb_typeof(v.item->'id') is distinct from 'string'
        or jsonb_typeof(v.item->'name') is distinct from 'string'
      else true end)
    or exists(select 1 from jsonb_array_elements(p_new_halls) h(item) where case
      when jsonb_typeof(h.item)='object' then (h.item-'id'-'venueId'-'name')<>'{}'::jsonb
        or jsonb_typeof(h.item->'id') is distinct from 'string'
        or jsonb_typeof(h.item->'venueId') is distinct from 'string'
        or jsonb_typeof(h.item->'name') is distinct from 'string'
      else true end) then
    raise exception 'Provide dates, hall IDs and any new venue or hall details.' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_array_elements(p_day_halls) d(item)
      where not exists(select 1 from unnest(p_days) calendar(day)
        where to_char(calendar.day,'YYYY-MM-DD')=d.item->>'day'))
    or exists(select 1 from jsonb_array_elements(p_day_halls) d(item)
      group by d.item->>'day' having count(*)>1)
    or exists(select 1 from jsonb_array_elements(p_day_halls) d(item)
      cross join lateral jsonb_array_elements(d.item->'hallIds') h(id) where jsonb_typeof(h.id)<>'string') then
    raise exception 'Choose halls for distinct dates listed in this activity.' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_array_elements(p_new_venues) v(item)
      group by (v.item->>'id')::uuid having count(*)>1)
    or exists(select 1 from jsonb_array_elements(p_new_halls) h(item)
      group by (h.item->>'id')::uuid having count(*)>1) then
    raise exception 'New venues and halls must have distinct IDs.' using errcode='22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('day',pair.day,'hallId',pair.hall_id)
    order by pair.day,pair.hall_id),'[]'::jsonb) into v_day_halls
  from (select distinct d.item->>'day' as day,h.id::uuid as hall_id from jsonb_array_elements(p_day_halls) d(item)
    cross join lateral jsonb_array_elements_text(d.item->'hallIds') h(id)) pair;
  if v_day_halls='[]'::jsonb then
    raise exception 'Choose at least one hall for an activity date.' using errcode='22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'name',regexp_replace(v.name,'^[[:space:]]+|[[:space:]]+$','','g'))
    order by v.id),'[]'::jsonb) into v_new_venues
  from jsonb_to_recordset(p_new_venues) v(id uuid,name text);
  select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'venueId',h."venueId",
      'name',regexp_replace(h.name,'^[[:space:]]+|[[:space:]]+$','','g'))
    order by h.id),'[]'::jsonb) into v_new_halls
  from jsonb_to_recordset(p_new_halls) h(id uuid,"venueId" uuid,name text);
  v_plan:=jsonb_build_object('dayHalls',v_day_halls,'newVenues',v_new_venues,'newHalls',v_new_halls);

  -- The selected creation command has already authenticated the actor,
  -- serialized the operation ID, and checked any existing creation receipt.
  if (p_created->>'duplicate')::boolean then
    select a.plan into v_previous from private.activity_initial_hall_plans a where a.event_id=v_event;
    if v_previous is distinct from v_plan then
      raise exception 'The operation ID was used with a different initial hall plan.' using errcode='22023';
    end if;
    return p_created;
  end if;

  for v_row in select v.id,v.name from jsonb_to_recordset(v_new_venues) v(id uuid,name text) loop
    perform private.save_map_venue(v_team,v_row.id,0,v_row.name,null,null,gen_random_uuid());
  end loop;
  for v_row in select h.id,h."venueId" venue_id,h.name from jsonb_to_recordset(v_new_halls) h(id uuid,"venueId" uuid,name text) loop
    perform private.save_map_hall(v_team,v_row.venue_id,v_row.id,0,v_row.name,gen_random_uuid());
  end loop;
  for v_row in select d.day,d."hallId" hall_id from jsonb_to_recordset(v_day_halls) d(day date,"hallId" uuid) loop
    perform private.attach_event_map_hall_for_day(v_team,v_event,v_row.hall_id,gen_random_uuid(),v_row.day);
  end loop;
  insert into private.activity_initial_hall_plans(event_id,plan) values(v_event,v_plan);
  return p_created;
end $$;

create function private.create_team_event_with_halls(
  p_operation_id uuid,p_team_id uuid,p_event_name text,p_days date[],p_hours jsonb,p_member_ids uuid[],
  p_day_halls jsonb,p_new_venues jsonb,p_new_halls jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_created jsonb:=private.create_team_event_with_members(p_operation_id,p_team_id,p_event_name,p_days,p_hours,p_member_ids);
begin
  return private.complete_initial_activity_hall_plan(v_created,p_days,p_day_halls,p_new_venues,p_new_halls);
end $$;

create function private.create_team_and_event_with_halls(
  p_operation_id uuid,p_team_name text,p_event_name text,p_display_name text,p_days date[],p_hours jsonb,
  p_day_halls jsonb,p_new_venues jsonb,p_new_halls jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_created jsonb:=private.create_team_and_event_selected(p_operation_id,p_team_name,p_event_name,p_display_name,p_days,p_hours);
begin
  return private.complete_initial_activity_hall_plan(v_created,p_days,p_day_halls,p_new_venues,p_new_halls);
end $$;

create function public.create_team_event_with_halls(
  p_operation_id uuid,p_team_id uuid,p_event_name text,p_days date[],p_hours jsonb,p_member_ids uuid[],
  p_day_halls jsonb,p_new_venues jsonb default '[]'::jsonb,p_new_halls jsonb default '[]'::jsonb
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.create_team_event_with_halls(p_operation_id,p_team_id,p_event_name,p_days,p_hours,p_member_ids,
    p_day_halls,p_new_venues,p_new_halls);
$$;

create function public.create_team_and_event_with_halls(
  p_operation_id uuid,p_team_name text,p_event_name text,p_display_name text,p_days date[],p_hours jsonb,
  p_day_halls jsonb,p_new_venues jsonb default '[]'::jsonb,p_new_halls jsonb default '[]'::jsonb
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.create_team_and_event_with_halls(p_operation_id,p_team_name,p_event_name,p_display_name,p_days,p_hours,
    p_day_halls,p_new_venues,p_new_halls);
$$;

revoke all on function private.complete_initial_activity_hall_plan(jsonb,date[],jsonb,jsonb,jsonb),
  private.create_team_event_with_halls(uuid,uuid,text,date[],jsonb,uuid[],jsonb,jsonb,jsonb),
  public.create_team_event_with_halls(uuid,uuid,text,date[],jsonb,uuid[],jsonb,jsonb,jsonb),
  private.create_team_and_event_with_halls(uuid,text,text,text,date[],jsonb,jsonb,jsonb,jsonb),
  public.create_team_and_event_with_halls(uuid,text,text,text,date[],jsonb,jsonb,jsonb,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function private.create_team_event_with_halls(uuid,uuid,text,date[],jsonb,uuid[],jsonb,jsonb,jsonb),
  public.create_team_event_with_halls(uuid,uuid,text,date[],jsonb,uuid[],jsonb,jsonb,jsonb),
  private.create_team_and_event_with_halls(uuid,text,text,text,date[],jsonb,jsonb,jsonb,jsonb),
  public.create_team_and_event_with_halls(uuid,text,text,text,date[],jsonb,jsonb,jsonb,jsonb)
  to authenticated;

notify pgrst,'reload schema';
commit;
