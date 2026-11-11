-- Independently editable Tokyo business hours for each activity day.
begin;

alter table public.event_days
  add column open_time time(0),
  add column close_time time(0),
  add column hours_revision bigint not null default 0 check (hours_revision >= 0),
  add constraint event_day_hours_valid check (
    (open_time is null and close_time is null) or
    (open_time is not null and close_time is not null and open_time <> close_time
      and open_time < time '24:00' and close_time < time '24:00'
      and extract(second from open_time) = 0 and extract(second from close_time) = 0)
  );

-- Carry forward legacy hours where they unambiguously describe one calendar day.
update public.event_days d set open_time=(e.starts_at at time zone 'Asia/Tokyo')::time,
  close_time=(e.ends_at at time zone 'Asia/Tokyo')::time,hours_revision=1
from public.events e
where (d.team_id,d.event_id)=(e.team_id,e.id)
  and d.day=(e.starts_at at time zone 'Asia/Tokyo')::date
  and e.ends_at>e.starts_at and e.ends_at<e.starts_at+interval '24 hours'
  and date_trunc('minute',e.starts_at)=e.starts_at and date_trunc('minute',e.ends_at)=e.ends_at
  and not exists(select 1 from public.event_days other
    where (other.team_id,other.event_id)=(d.team_id,d.event_id) and other.day<>d.day);

create function private.event_day_hours_json(p_day public.event_days) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('date',p_day.day,'openTime',left(p_day.open_time::text,5),
    'closeTime',left(p_day.close_time::text,5),'revision',p_day.hours_revision::text);
$$;

create or replace function private.event_days_row(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('days',coalesce(d.days,'[]'::jsonb),'revision',e.event_days_revision::text,
    'schedules',coalesce(d.schedules,'[]'::jsonb))
  from public.events e cross join lateral (
    select jsonb_agg(day_row.day order by day_row.day) as days,
      jsonb_agg(private.event_day_hours_json(day_row) order by day_row.day) as schedules
    from public.event_days day_row where (day_row.team_id,day_row.event_id)=(e.team_id,e.id)
  ) d
  where (e.team_id,e.id)=(p_team_id,p_event_id);
$$;

create function private.valid_event_day_hours(p_open text,p_close text) returns boolean
language sql immutable security invoker set search_path='' as $$
  select (p_open is null and p_close is null) or coalesce(
    p_open ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and
    p_close ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and p_open<>p_close,false);
$$;

create function private.set_event_day_hours(p_team_id uuid,p_event_id uuid,p_day date,
  p_open_time text,p_close_time text,p_expected_revision bigint) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_day public.event_days%rowtype;
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  if not private.valid_event_day_hours(p_open_time,p_close_time) then
    raise exception 'Provide two distinct local clock times or leave both blank.' using errcode='22023';
  end if;
  select * into v_day from public.event_days d where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,p_day);
  if not found then raise exception 'The activity day is unavailable.' using errcode='40001'; end if;
  if v_day.hours_revision>0 and v_day.open_time is not distinct from p_open_time::time
    and v_day.close_time is not distinct from p_close_time::time then
    return private.event_day_hours_json(v_day);
  end if;
  if v_day.hours_revision is distinct from p_expected_revision then
    raise exception 'Activity day hours changed.' using errcode='40001';
  end if;
  update public.event_days d set open_time=p_open_time::time,close_time=p_close_time::time,hours_revision=d.hours_revision+1
    where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,p_day) returning * into v_day;
  return private.event_day_hours_json(v_day);
end;
$$;

create function public.set_event_day_hours(p_team_id uuid,p_event_id uuid,p_day date,
  p_open_time text,p_close_time text,p_expected_revision bigint) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.set_event_day_hours(p_team_id,p_event_id,p_day,p_open_time,p_close_time,p_expected_revision);
$$;

create table private.activity_initial_hours (
  event_id uuid primary key references public.events(id),
  hours jsonb not null check (jsonb_typeof(hours)='array')
);
alter table private.activity_initial_hours enable row level security;
revoke all on table private.activity_initial_hours from public,anon,authenticated;
create trigger activity_initial_hours_immutable before update or delete on private.activity_initial_hours
  for each row execute function private.reject_mutation();

create function private.create_activity_with_schedule(p_create_team boolean,p_operation_id uuid,p_team_id uuid,
  p_team_name text,p_event_name text,p_display_name text,p_days date[],p_hours jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_created jsonb;
  v_team uuid;
  v_event uuid;
  v_initial_hours jsonb;
begin
  if jsonb_typeof(p_hours) is distinct from 'array' or pg_column_size(p_hours)>65536 then
    raise exception 'Provide one pair of hours or null for each activity day.' using errcode='22023';
  end if;
  if jsonb_array_length(p_hours) is distinct from cardinality(p_days) then
    raise exception 'Provide one pair of hours or null for each activity day.' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_array_elements(p_hours) h(value) where case jsonb_typeof(h.value)
    when 'null' then false
    when 'object' then jsonb_typeof(h.value->'openTime') is distinct from 'string'
      or jsonb_typeof(h.value->'closeTime') is distinct from 'string'
      or (h.value-'openTime'-'closeTime')<>'{}'::jsonb
      or not private.valid_event_day_hours(h.value->>'openTime',h.value->>'closeTime')
    else true end) then
    raise exception 'Provide two distinct local clock times per scheduled day.' using errcode='22023';
  end if;
  v_created:=private.create_activity_with_days(p_create_team,p_operation_id,p_team_id,p_team_name,p_event_name,p_display_name,p_days);
  v_team:=(v_created->>'teamId')::uuid;
  v_event:=(v_created->>'eventId')::uuid;
  if (v_created->>'duplicate')::boolean then
    select i.hours into v_initial_hours from private.activity_initial_hours i where i.event_id=v_event;
    if v_initial_hours is distinct from p_hours then
      raise exception 'The operation ID was already used with different activity hours.' using errcode='22023';
    end if;
    return v_created;
  end if;
  update public.event_days d set open_time=(h.value->>'openTime')::time,close_time=(h.value->>'closeTime')::time,hours_revision=1
  from jsonb_array_elements(p_hours) with ordinality h(value,ordinal)
  where (d.team_id,d.event_id,d.day)=(v_team,v_event,p_days[h.ordinal::integer]);
  insert into private.activity_initial_hours(event_id,hours) values(v_event,p_hours);
  return v_created;
end;
$$;

create function public.create_team_and_event_with_schedule(p_operation_id uuid,p_team_name text,p_event_name text,
  p_display_name text,p_days date[],p_hours jsonb) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.create_activity_with_schedule(true,p_operation_id,null,p_team_name,p_event_name,p_display_name,p_days,p_hours);
$$;

create function public.create_team_event_with_schedule(p_operation_id uuid,p_team_id uuid,p_event_name text,
  p_days date[],p_hours jsonb) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.create_activity_with_schedule(false,p_operation_id,p_team_id,null,p_event_name,null,p_days,p_hours);
$$;

create function private.field_deferral_time_allowed(p_event public.events,p_day date,p_due timestamptz) returns boolean
language plpgsql stable security invoker set search_path='' as $$
declare v_day public.event_days%rowtype; v_start timestamptz; v_end timestamptz;
begin
  if p_due is null or not isfinite(p_due) then return false; end if;
  if p_day is not null then
    select * into v_day from public.event_days d where (d.team_id,d.event_id,d.day)=(p_event.team_id,p_event.id,p_day);
    if v_day.hours_revision>0 then
      if v_day.open_time is null then return (p_due at time zone 'Asia/Tokyo')::date=p_day; end if;
      v_start:=(p_day+v_day.open_time) at time zone 'Asia/Tokyo';
      v_end:=(p_day+case when v_day.close_time<v_day.open_time then 1 else 0 end+v_day.close_time) at time zone 'Asia/Tokyo';
      return p_due between v_start+interval '1 hour' and v_end+interval '1 hour';
    end if;
    if (p_due at time zone 'Asia/Tokyo')::date<>p_day then return false; end if;
  end if;
  if p_event.starts_at is not null and p_event.ends_at is not null and
    (p_day is null or p_day between (p_event.starts_at at time zone 'Asia/Tokyo')::date and (p_event.ends_at at time zone 'Asia/Tokyo')::date) then
    return p_due between p_event.starts_at+interval '1 hour' and p_event.ends_at+interval '1 hour';
  end if;
  return true;
end;
$$;

revoke all on function private.event_day_hours_json(public.event_days),private.valid_event_day_hours(text,text),
  private.field_deferral_time_allowed(public.events,date,timestamptz),
  private.set_event_day_hours(uuid,uuid,date,text,text,bigint),public.set_event_day_hours(uuid,uuid,date,text,text,bigint),
  private.create_activity_with_schedule(boolean,uuid,uuid,text,text,text,date[],jsonb),
  public.create_team_and_event_with_schedule(uuid,text,text,text,date[],jsonb),
  public.create_team_event_with_schedule(uuid,uuid,text,date[],jsonb) from public,anon,authenticated;
grant execute on function private.event_day_hours_json(public.event_days),
  private.set_event_day_hours(uuid,uuid,date,text,text,bigint),public.set_event_day_hours(uuid,uuid,date,text,text,bigint),
  private.create_activity_with_schedule(boolean,uuid,uuid,text,text,text,date[],jsonb),
  public.create_team_and_event_with_schedule(uuid,text,text,text,date[],jsonb),
  public.create_team_event_with_schedule(uuid,uuid,text,date[],jsonb) to authenticated;

notify pgrst,'reload schema';
commit;
